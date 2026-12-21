import "dotenv/config";

const isProd = process.env.NODE_ENV === "production";

export const AUTH_COOKIE_NAME = "token";

// Shared by res.cookie and res.clearCookie so they always match.
// Frontend and API are same-site, so "lax" is enough.
export const authCookieOptions = {
  httpOnly: true,
  secure: isProd,
  sameSite: "lax",
  path: "/",
  maxAge: 7 * 24 * 60 * 60 * 1000, // match the JWT expiry
  ...(process.env.COOKIE_DOMAIN ? { domain: process.env.COOKIE_DOMAIN } : {}),
};
