globalThis.ZT = globalThis.ZT || {};
(() => {
  const REDACTED = '[redacted]';
  const KEY_WORDS = '(?:api[_-]?key|access[_-]?key|private[_-]?key|secret|token(?!s)|passw(?:or)?d|passwd|pwd|credentials?|session[_-]?(?:id|key)|cookie|(?<![A-Za-z])pin(?![A-Za-z]))';
  const ID_START = '(?<![A-Za-z0-9_.\\-])';
  const ID = '[A-Za-z0-9_.\\-]';

  const PEM_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----(?:[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|[\s\S]*)/g;
  const COOKIE_HEADER_RE = /\b((?:set-)?cookie\s*:\s*)[^\r\n]+/gi;
  const AUTH_HEADER_RE = /\b((?:proxy-)?authorization["']?\s*[:=]\s*["']?(?:(?:basic|bearer|token|digest|negotiate)\s+)?)[^\s"',;]+/gi;
  const URL_PASSWORD_RE = /\b([a-z][a-z0-9+.\-]{1,20}:\/\/[^\s/?#@:]*:)[^\s/?#]*@/gi;
  const URL_USERINFO_RE = /\b([a-z][a-z0-9+.\-]{1,20}:\/\/)[^\s/?#@:]+@/gi;
  const WEBHOOK_URL_RE = /\b(https?:\/\/(?:hooks\.slack\.com\/(?:services|workflows|triggers)|(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/api(?:\/v\d+)?\/webhooks)\/)[A-Za-z0-9_\-/]+/gi;
  const JWT_RE = /\beyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}(?:\.[A-Za-z0-9_\-]+)?/g;
  const TELEGRAM_TOKEN_RE = /(?<![A-Za-z0-9])(bot)?(\d{5,}):[A-Za-z0-9_\-]{20,}/gi;
  const VENDOR_TOKEN_RE = /(?<![A-Za-z0-9_])(?:sk-[A-Za-z0-9_\-]{12,}|gh[pousr]_[A-Za-z0-9]{12,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_\-]{16,}|ck_[A-Za-z0-9_\-]{10,}|xox[abposr]-[A-Za-z0-9\-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[0-9A-Za-z_\-]{30,}|ya29\.[0-9A-Za-z_\-]{20,}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|npm_[A-Za-z0-9]{30,}|hf_[A-Za-z0-9]{30,})|(?<![A-Za-z0-9_/:.])1\/\/[0-9A-Za-z_\-]{20,}/g;
  const BEARER_RE = /\b(bearer\s+)[A-Za-z0-9_\-./+=~]{8,}/gi;
  const QUERY_PARAM_RE = /([?&](?:code|state|sig|signature|key|auth|session)=)[^&\s#"'<>]+/gi;
  const KEY_VALUE_RE = new RegExp(`${ID_START}(?<pre>["']?(?=${ID}*?${KEY_WORDS})(?=(?<run>${ID}+))\\k<run>["']?\\s*[:=]\\s*)(?<val>"[^"]*"|'[^']*'|[^\\s"',;&<>]+)`, 'gi');
  const CLI_FLAG_RE = new RegExp(`(?<![\\w-])(?<pre>--?(?=[a-z0-9_-]*?${KEY_WORDS})(?=(?<run>[a-z0-9_-]+))\\k<run>[ \\t]+)(?:"[^"]*"|'[^']*'|(?!-)[^\\s"'\`<>]+)`, 'gi');
  const BASIC_USER_RE = /(?<![\w-])(-u|--user)([ =]+)[^\s:"']+:[^\s"']+/g;
  const SPACE_KEYWORD_RE = /(?<![A-Za-z0-9_.\-])(password|passwd|passcode|token|secret|pin|api[_-]?key)(\s+)(?=[A-Za-z0-9_\-./+=]*\d)[A-Za-z0-9_\-./+=]{6,}/gi;

  const kvSub = (match, ...args) => {
    const groups = args.at(-1);
    const val = groups?.val || '';
    if (val === '""' || val === "''") return match;
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      return `${groups.pre}${val[0]}${REDACTED}${val[0]}`;
    }
    return `${groups.pre}${REDACTED}`;
  };

  function redactLine(line) {
    if (!line) return '';
    return line
      .replace(COOKIE_HEADER_RE, (_, pre) => pre + REDACTED)
      .replace(AUTH_HEADER_RE, (_, pre) => pre + REDACTED)
      .replace(URL_PASSWORD_RE, (_, pre) => `${pre}${REDACTED}@`)
      .replace(URL_USERINFO_RE, (_, pre) => `${pre}${REDACTED}@`)
      .replace(WEBHOOK_URL_RE, (_, pre) => pre + REDACTED)
      .replace(JWT_RE, REDACTED)
      .replace(TELEGRAM_TOKEN_RE, (_, bot, id) => `${bot || ''}${id}:${REDACTED}`)
      .replace(VENDOR_TOKEN_RE, REDACTED)
      .replace(BEARER_RE, (_, pre) => pre + REDACTED)
      .replace(QUERY_PARAM_RE, (_, pre) => pre + REDACTED)
      .replace(KEY_VALUE_RE, kvSub)
      .replace(CLI_FLAG_RE, (_, pre) => pre + REDACTED)
      .replace(BASIC_USER_RE, (_, flag, sep) => `${flag}${sep}${REDACTED}`)
      .replace(SPACE_KEYWORD_RE, (_, word, sep) => `${word}${sep}${REDACTED}`);
  }

  // Linear-time, idempotent secret redaction. Call BEFORE truncating/clipping so
  // partial secrets at boundaries cannot slip below minimum length rules.
  ZT.redactText = (text) => {
    if (text === null || text === undefined || text === '') return '';
    const whole = String(text).replace(PEM_RE, '[redacted private key]');
    return whole.split('\n').map(redactLine).join('\n');
  };
})();
