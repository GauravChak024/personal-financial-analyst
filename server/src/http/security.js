// Being on localhost isn't enough: a web page could point its own name at this port or post to it. So the Host and Origin
// must be ours, and pages may load nothing from elsewhere.

export function localOnly(cfg) {
  return (req, res, next) => {
    const port = cfg.app.port; // read per request: tests bind a random port after creating the app
    const allowed = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
    if (!allowed.has(req.headers.host ?? '')) return res.status(421).json({ error: 'host not allowed' });
    const origin = req.headers.origin;
    if (origin && req.method !== 'GET' && !allowed.has(origin.replace(/^https?:\/\//, ''))) {
      return res.status(403).json({ error: 'origin not allowed' });
    }
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('content-security-policy',
      "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'");
    next();
  };
}
