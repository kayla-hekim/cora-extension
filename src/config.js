// Configuration Manager
// Note: In Chrome extensions, we'll need to manually set these or use chrome.storage
// For development, you can hardcode them here temporarily

const config = {
  // OpenAI Configuration
  openai: {
    // OpenAI API key is configured by users through Settings UI
    apiKey: '', // Will be loaded from chrome.storage
    model: 'gpt-4o-mini', // Updated to correct model name
    maxTokens: 1500,
    temperature: 0.7
  },
  
  // Search Sources
  // theCourseForum is looked up directly (no search API, no key).
  // Everything that depends on theCourseForum's URLs or page markup lives here,
  // so if their site changes, update these values instead of the code.
  sources: {
    theCourseForum: {
      name: 'theCourseForum',
      siteSearch: 'thecourseforum.com',
      enabled: true,
      baseUrl: 'https://thecourseforum.com',
      // Course page ({mnemonic}, {number})
      coursePath: '/course/{mnemonic}/{number}/',
      // Query added to the course page so it lists every past instructor,
      // not just the current semester's
      allInstructorsQuery: 'latest=false',
      // Fallback when the course page isn't found at the expected path ({query})
      searchPath: '/search/?q={query}',
      // Links from a course page to one instructor's page for that course
      instructorLinkPattern: '/course/\\d+/\\d+/',
      // CSS class holding the instructor's name inside each link
      instructorNameClass: 'instructor-card__name'
    },
    // Paused: Reddit blocks unauthenticated search (403) and paid search is
    // out of scope for now. See issues #2 and #7.
    reddit: {
      name: 'Reddit',
      siteSearch: 'reddit.com/r/uva',
      enabled: false
    }
  }
};

// Function to load config from chrome storage
async function loadConfig() {
  console.log('[Cora][Config] Loading configuration...');
  return new Promise((resolve) => {
    chrome.storage.local.get(['openaiApiKey'], (result) => {
      if (result.openaiApiKey) {
        console.log('[Cora][Config] Found OpenAI API key in storage');
        config.openai.apiKey = result.openaiApiKey;
      } else {
        console.log('[Cora][Config] No OpenAI API key found in storage');
      }
      
      // Validate configuration
      const validation = validateConfig();
      if (!validation.valid) {
        console.warn('[Cora][Config] Configuration validation failed:', validation.errors);
      } else {
        console.log('[Cora][Config] Configuration validated successfully');
      }
      
      resolve(config);
    });
  });
}

// Function to save OpenAI API key to chrome storage
async function saveOpenAIKey(apiKey) {
  console.log('[Cora][Config] Saving OpenAI API key to storage...');
  return new Promise((resolve, reject) => {
    if (!apiKey || apiKey.trim() === '') {
      reject(new Error('API key cannot be empty'));
      return;
    }
    
    chrome.storage.local.set({ openaiApiKey: apiKey.trim() }, () => {
      if (chrome.runtime.lastError) {
        console.error('[Cora][Config] Error saving API key:', chrome.runtime.lastError);
        reject(new Error(chrome.runtime.lastError.message));
      } else {
        console.log('[Cora][Config] OpenAI API key saved successfully');
        config.openai.apiKey = apiKey.trim();
        resolve();
      }
    });
  });
}

// Function to get the current OpenAI API key
async function getOpenAIKey() {
  return new Promise((resolve) => {
    chrome.storage.local.get(['openaiApiKey'], (result) => {
      resolve(result.openaiApiKey || '');
    });
  });
}

// Validate configuration
function validateConfig() {
  const errors = [];
  
  if (!config.openai.apiKey || config.openai.apiKey.trim() === '') {
    errors.push('OpenAI API key is missing');
  }
  return {
    valid: errors.length === 0,
    errors
  };
}

// Check if APIs are configured
function isConfigured() {
  const validation = validateConfig();
  return validation.valid;
}

export { config, loadConfig, saveOpenAIKey, getOpenAIKey, validateConfig, isConfigured };

