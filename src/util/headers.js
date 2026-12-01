// 3.12.23 -> 01.12.26

// One browser for the whole program: a real browser does not change at every page.
// Chrome writes only the major version in the user agent, update it now and then (157 is stable in 11.2026)

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36';
const ACCEPT_LANGUAGE = 'it-IT,it;q=0.9,en-US;q=0.8,en;q=0.7';

/** User agent of the program, always the same */
function getHeaders() {
  return USER_AGENT;
}

/** Headers that a browser sends with every request, the ones given win over them */
function browserHeaders(headers = {}) {
  const merged = { 'user-agent': USER_AGENT, 'accept-language': ACCEPT_LANGUAGE };
  for (const [name, value] of Object.entries(headers)) merged[name.toLowerCase()] = value;
  return merged;
}

module.exports = { getHeaders, browserHeaders, USER_AGENT, ACCEPT_LANGUAGE };
