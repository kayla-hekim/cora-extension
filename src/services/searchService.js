// Search Service
// Finds pages about a course and its professor.
//
// theCourseForum is looked up directly from its URL patterns (no search API,
// no key, no cost). The patterns and page markers live in config.sources so a
// change on theCourseForum's side is a config edit, not a code change.
// Runs in the background service worker, so there is no DOMParser: HTML is
// read with regular expressions.

class SearchService {
  /**
   * @param {object} sourcesConfig - config.sources
   */
  constructor(sourcesConfig) {
    this.sources = sourcesConfig;
    this.tcf = sourcesConfig.theCourseForum;
  }

  /**
   * Find pages for one source
   * @param {object} courseInfo - { courseNumber: 'CS 2100', professor: 'First Last', courseName }
   * @param {string} site - a source's siteSearch value, e.g. 'thecourseforum.com'
   * @returns {Promise<Array>} - [{ title, url, snippet, displayUrl }]
   */
  async searchCourse(courseInfo, site) {
    if (site === this.tcf.siteSearch) {
      return this._searchTheCourseForum(courseInfo);
    }
    throw new Error(`No search method for ${site}`);
  }

  /**
   * Search several sources in parallel. One failing source doesn't stop the others.
   * @param {object} courseInfo
   * @param {Array<string>} sites
   * @returns {Promise<object>} - { [site]: { site, results, success, error? } }
   */
  async searchMultipleSources(courseInfo, sites) {
    const results = await Promise.all(sites.map(site =>
      this.searchCourse(courseInfo, site)
        .then(results => ({ site, results, success: true }))
        .catch(error => {
          console.warn(`[Cora][Search][Warning] Search failed for ${site}: ${error.message}`);
          return { site, error: error.message, success: false };
        })
    ));

    return results.reduce((acc, result) => {
      acc[result.site] = result;
      return acc;
    }, {});
  }

  // ---------------------------------------------------------------------------
  // theCourseForum
  // ---------------------------------------------------------------------------

  async _searchTheCourseForum(courseInfo) {
    const code = this._parseCourseCode(courseInfo.courseNumber);
    if (!code) {
      throw new Error(`Couldn't read a course code from "${courseInfo.courseNumber}"`);
    }

    const coursePage = await this._findCoursePage(code);
    if (!coursePage) {
      console.log(`[Cora][Search][TCF] No theCourseForum page for ${code.mnemonic} ${code.number}`);
      return [];
    }

    const courseResult = {
      title: `${code.mnemonic} ${code.number} on theCourseForum`,
      url: coursePage.url,
      snippet: `Course page for ${code.mnemonic} ${code.number} with ratings for each instructor.`,
      displayUrl: this.tcf.siteSearch
    };

    const instructors = this._parseInstructors(coursePage.html);
    console.log(`[Cora][Search][TCF] Found ${instructors.length} instructors on ${coursePage.url}`);

    if (instructors.length === 0 && courseInfo.professor) {
      // The course page loaded but no instructor links matched: likely a
      // layout change on theCourseForum. Keep going with the course page.
      console.warn('[Cora][Search][TCF] No instructor links found; theCourseForum layout may have changed (check config.sources.theCourseForum)');
    }

    const match = courseInfo.professor
      ? this._matchInstructor(courseInfo.professor, instructors)
      : null;

    if (!match) {
      return [courseResult];
    }

    console.log(`[Cora][Search][TCF] Matched "${courseInfo.professor}" to "${match.name}"`);
    return [
      {
        title: `${match.name} – ${code.mnemonic} ${code.number} reviews on theCourseForum`,
        url: match.url,
        snippet: `Student reviews of ${match.name} teaching ${code.mnemonic} ${code.number}.`,
        displayUrl: this.tcf.siteSearch
      },
      courseResult
    ];
  }

  /**
   * 'CS 2100' / 'cs2100' -> { mnemonic: 'CS', number: '2100' }
   */
  _parseCourseCode(courseNumber) {
    const m = (courseNumber || '').trim().match(/^([A-Za-z]{2,6})\s*(\d{4})/);
    return m ? { mnemonic: m[1].toUpperCase(), number: m[2] } : null;
  }

  /**
   * Load the course page from its expected path, falling back to
   * theCourseForum's own search page if that path no longer works.
   * @returns {Promise<{url, html}|null>}
   */
  async _findCoursePage({ mnemonic, number }) {
    const direct = this._withAllInstructors(
      this.tcf.baseUrl + this._fill(this.tcf.coursePath, { mnemonic, number }));
    const page = await this._fetchHtml(direct);
    if (page) return { url: direct, html: page };

    // Fallback: search theCourseForum and follow the link for this course
    const searchUrl = this.tcf.baseUrl + this._fill(this.tcf.searchPath, { query: `${mnemonic} ${number}` });
    const searchHtml = await this._fetchHtml(searchUrl);
    if (!searchHtml) return null;

    const linkRe = new RegExp(`href="([^"]*/${mnemonic}/${number}/?)"`, 'i');
    const link = searchHtml.match(linkRe);
    if (!link) return null;

    const url = this._withAllInstructors(new URL(link[1], this.tcf.baseUrl).href);
    const html = await this._fetchHtml(url);
    return html ? { url, html } : null;
  }

  /**
   * Pull instructor links and names from a course page
   * @returns {Array<{name, url}>}
   */
  _parseInstructors(html) {
    const anchorRe = new RegExp(
      `<a[^>]*href="(${this.tcf.instructorLinkPattern})"[^>]*>([\\s\\S]*?)</a>`, 'gi'
    );
    const nameRe = new RegExp(`class="[^"]*\\b${this.tcf.instructorNameClass}\\b[^"]*"[^>]*>([^<]+)<`, 'i');

    const seen = new Set();
    const instructors = [];
    for (const [, href, inner] of html.matchAll(anchorRe)) {
      if (seen.has(href)) continue;
      seen.add(href);
      // Prefer the name element; otherwise use the link's first line of text
      const named = inner.match(nameRe);
      const text = named
        ? named[1]
        : inner.replace(/<[^>]+>/g, '\n').split('\n').map(s => s.trim()).find(Boolean);
      const name = this._decode((text || '').trim());
      if (name) instructors.push({ name, url: new URL(href, this.tcf.baseUrl).href });
    }
    return instructors;
  }

  /**
   * Match the SIS instructor name to a theCourseForum instructor.
   * Tries: exact name, then first initial + last name, then a unique last name.
   */
  _matchInstructor(professor, instructors) {
    const target = this._nameParts(professor);
    if (!target) return null;
    const candidates = instructors
      .map(i => ({ ...i, parts: this._nameParts(i.name) }))
      .filter(i => i.parts);

    const exact = candidates.find(c => c.parts.full === target.full);
    if (exact) return exact;

    const initialLast = candidates.find(c =>
      c.parts.last === target.last && c.parts.first[0] === target.first[0]);
    if (initialLast) return initialLast;

    const sameLast = candidates.filter(c => c.parts.last === target.last);
    return sameLast.length === 1 ? sameLast[0] : null;
  }

  _nameParts(name) {
    const words = (name || '')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase().replace(/[^a-z\s-]/g, ' ')
      .split(/\s+/).filter(Boolean);
    if (words.length === 0) return null;
    return { first: words[0], last: words[words.length - 1], full: words.join(' ') };
  }

  // ---------------------------------------------------------------------------
  // helpers
  // ---------------------------------------------------------------------------

  /** Returns the page's HTML, null on 404, and throws on other failures. */
  async _fetchHtml(url) {
    let response;
    try {
      response = await fetch(url, { headers: { Accept: 'text/html' } });
    } catch (error) {
      throw new Error(`Couldn't reach ${new URL(url).host}: ${error.message}`);
    }
    if (response.status === 404) return null;
    if (!response.ok) {
      throw new Error(`${new URL(url).host} returned ${response.status}`);
    }
    return response.text();
  }

  _withAllInstructors(url) {
    const query = this.tcf.allInstructorsQuery;
    if (!query) return url;
    return url + (url.includes('?') ? '&' : '?') + query;
  }

  _fill(template, values) {
    return template.replace(/\{(\w+)\}/g, (_, key) => encodeURIComponent(values[key] ?? ''));
  }

  _decode(text) {
    return text
      .replace(/&amp;/g, '&').replace(/&#39;|&#x27;/g, "'")
      .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  }
}

// Stub implementation for testing without network access
class SearchServiceStub extends SearchService {
  constructor() {
    super({ theCourseForum: { siteSearch: 'thecourseforum.com' } });
  }

  async searchCourse(courseInfo, site) {
    console.log(`[STUB] Searching ${site} for:`, courseInfo);
    await new Promise(resolve => setTimeout(resolve, 300));
    return [
      {
        title: `${courseInfo.courseNumber} with Professor ${courseInfo.professor} - ${site}`,
        url: `https://${site}/course/${courseInfo.courseNumber}`,
        snippet: `Student reviews and ratings for ${courseInfo.courseName} taught by ${courseInfo.professor}. Overall rating: 4.5/5.`,
        displayUrl: site
      }
    ];
  }
}

export { SearchService, SearchServiceStub };
