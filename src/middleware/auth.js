const jwt = require('jsonwebtoken');
const User = require('../models/User');

const COOKIE = 'gmu_token';
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function setSession(req, res, user) {
  const token = jwt.sign({ id: String(user._id), role: user.role }, process.env.JWT_SECRET, { expiresIn: '7d' });
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: req.secure, // true automatically when served over HTTPS (trust proxy is on)
    maxAge: MAX_AGE_MS,
  });
  return token;
}

function clearSession(res) {
  res.clearCookie(COOKIE);
}

const userCache = new Map();
const USER_CACHE_TTL_MS = 15000;

function invalidateUserCache(userId) {
  if (userId) userCache.delete(String(userId));
}

async function currentUser(req) {
  const authHdr = String(req.headers.authorization || '');
  const bearer = authHdr.startsWith('Bearer ') ? authHdr.slice(7).trim() : '';
  const token = req.cookies?.[COOKIE] || bearer;
  if (!token) return null;
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    const id = String(payload.id);
    const cached = userCache.get(id);
    if (cached && cached.exp > Date.now()) return cached.user;

    const u = await User.findById(id).select('-passwordHash').lean();
    if (!u) return null;
    u.id = u._id;
    u.toPublic = () => ({
      id: u._id,
      name: u.name,
      email: u.email,
      phone: u.phone,
      dept: u.dept,
      sem: u.sem,
      section: u.section,
      college: u.college,
      role: u.role,
      createdAt: u.createdAt,
      lastLoginAt: u.lastLoginAt,
    });
    userCache.set(id, { user: u, exp: Date.now() + USER_CACHE_TTL_MS });
    return u;
  } catch {
    return null;
  }
}

/** auth() = any logged-in user; auth('admin') or auth('volunteer','admin') = only those roles. */
function auth(...roles) {
  return async (req, res, next) => {
    const user = await currentUser(req);
    if (!user) return res.status(401).json({ error: 'Please log in to continue.' });
    if (roles.length && !roles.includes(user.role)) {
      return res.status(403).json({ error: 'You do not have access to this.' });
    }
    req.user = user;
    next();
  };
}

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  err.expose = true;
  return err;
}

module.exports = { auth, setSession, clearSession, httpError, invalidateUserCache };
