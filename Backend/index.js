import dotenv from "dotenv";
dotenv.config(); // load env first

import express from "express";
import mongoose from "mongoose";
import cors from "cors";
import cookieParser from "cookie-parser";
import { passport, handleGoogleCallback } from "./controllers/user_func.js";
import {
  requestLogger,
  globalErrorHandler,
  sendServerError,
  logError,
  classifyError,
  diagnoseDbError,
  exposeDetails,
} from "./utils/errorHandler.js";

import bookRoute from "./routes/book_route.js";
import userRoute from "./routes/user_route.js";
import cartRoute from "./routes/cart_route.js";
import orderRoute from "./routes/order_route.js";
import favoriteRoute from "./routes/favorite_route.js";
import adminRoute from "./routes/admin_route.js";

// ---------------------------------------------------------------------------
// Process level safety nets: never fail silently
// ---------------------------------------------------------------------------
process.on("unhandledRejection", (reason) => {
  logError(reason instanceof Error ? reason : new Error(String(reason)), "unhandledRejection");
});
process.on("uncaughtException", (error) => {
  logError(error, "uncaughtException");
  process.exit(1); // let Render restart the service
});

// ---------------------------------------------------------------------------
// Startup configuration check (variable NAMES only, never values)
// ---------------------------------------------------------------------------
const REQUIRED_ENV = [
  "MONGO_URL",
  "JWT_KEY",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "FRONTEND_URL",
];
const OPTIONAL_ENV = ["GOOGLE_CALLBACK_URL", "COOKIE_EXPIRY", "NODE_ENV", "PORT", "EXPOSE_ERROR_DETAILS"];

const missingEnv = REQUIRED_ENV.filter((name) => !process.env[name]);
console.log(
  `[startup] NODE_ENV=${process.env.NODE_ENV || "(not set)"} | Node ${process.version}`
);
console.log(`[startup] required env set: ${REQUIRED_ENV.filter((n) => process.env[n]).join(", ") || "none"}`);
if (missingEnv.length) {
  console.error(`[startup] MISSING REQUIRED ENV VARS: ${missingEnv.join(", ")}`);
}
console.log(
  `[startup] optional env: ${OPTIONAL_ENV.map((n) => `${n}=${process.env[n] ? "set" : "unset"}`).join(", ")}`
);

const app = express();
app.use(requestLogger);
app.use(cookieParser());

const PORT = process.env.PORT || 4001;
const URL = process.env.MONGO_URL;

// ---------------------------------------------------------------------------
// MongoDB connection (retries, and remembers the exact reason it last failed)
// ---------------------------------------------------------------------------
let lastDbError = null;

// Print the connection target without credentials
const describeMongoTarget = (uri) => {
  if (!uri) return "(MONGO_URL not set)";
  return uri.replace(/\/\/[^@/]+@/, "//***:***@");
};

const connectDb = async (attempt = 1) => {
  console.log(`[mongodb] connecting (attempt ${attempt}) to ${describeMongoTarget(URL)}`);
  try {
    await mongoose.connect(URL, { serverSelectionTimeoutMS: 10000 });
    lastDbError = null;
    console.log("MongoDB connected successfully.");
  } catch (error) {
    lastDbError = error;
    const hint = diagnoseDbError(error);
    console.error(
      `[mongodb] CONNECTION FAILED (attempt ${attempt}): ${error.name}: ${error.message}` +
        (error.code !== undefined ? ` (code ${error.code})` : "") +
        (hint ? `\n   hint: ${hint}` : "")
    );
    // Mongoose does not retry a failed *initial* connection on its own, so retry here.
    const delay = Math.min(30000, 5000 * attempt);
    console.log(`[mongodb] retrying in ${delay / 1000}s...`);
    setTimeout(() => connectDb(attempt + 1), delay);
  }
};

mongoose.connection.on("connected", () => console.log("[mongodb] event: connected"));
mongoose.connection.on("disconnected", () => console.warn("[mongodb] event: disconnected"));
mongoose.connection.on("reconnected", () => console.log("[mongodb] event: reconnected"));
mongoose.connection.on("error", (error) => {
  lastDbError = error;
  console.error(`[mongodb] event: error ${error.name}: ${error.message}`);
});

connectDb();

app.use(
  cors({
    origin: [process.env.FRONTEND_URL, "http://localhost:5173"],
    credentials: true,
  })
);

app.use(express.json());
app.use(express.urlencoded({ extended: false }));

// Initialize Passport
app.use(passport.initialize());

// ---------------------------------------------------------------------------
// Health check: open /health to see the real state of the server and database
// ---------------------------------------------------------------------------
const DB_STATES = ["disconnected", "connected", "connecting", "disconnecting"];
app.get("/health", (req, res) => {
  const db = DB_STATES[mongoose.connection.readyState] || "unknown";
  const ok = db === "connected";
  const body = { status: ok ? "ok" : "degraded", db, uptimeSeconds: Math.round(process.uptime()) };
  if (exposeDetails()) {
    if (missingEnv.length) body.missingEnv = missingEnv;
    if (lastDbError) {
      body.dbError = {
        name: lastDbError.name,
        message: lastDbError.message,
        hint: diagnoseDbError(lastDbError),
      };
    }
  }
  res.status(ok ? 200 : 503).json(body);
});

// Fail fast (with the real reason) instead of hanging for 10s when the DB is down
const requireDb = (req, res, next) => {
  const state = mongoose.connection.readyState;
  if (state === 1 || state === 2) return next(); // connected, or still connecting (queries will buffer)
  const error =
    lastDbError ||
    Object.assign(new Error("MongoDB is not connected"), { name: "MongoNetworkError" });
  return sendServerError(res, error, "db-guard");
};

// Routes
app.use("/book", requireDb, bookRoute);
// /user/me and /user/logout only use the JWT cookie, so they don't need the database
app.use(
  "/user",
  (req, res, next) => (["/me", "/logout"].includes(req.path) ? next() : requireDb(req, res, next)),
  userRoute
);
app.use("/cart", requireDb, cartRoute);
app.use("/order", requireDb, orderRoute);
app.use("/favorite", requireDb, favoriteRoute);
app.use("/admin", requireDb, adminRoute);

// Google OAuth Routes (at root level to match Google Cloud Console configuration)
app.get(
  "/google",
  passport.authenticate("google", {
    scope: ["profile", "email"]
  })
);

app.get("/google/callback", (req, res, next) => {
  passport.authenticate("google", { session: false }, (err, user, info) => {
    const frontendUrl = process.env.FRONTEND_URL || "http://localhost:5173";
    if (err) {
      logError(err, "google-callback", req);
      const { code } = classifyError(err);
      const reason = code.startsWith("DATABASE") ? "database_unavailable" : "server_error";
      return res.redirect(`${frontendUrl}/login?error=${reason}`);
    }
    if (!user) {
      // e.g. user clicked "Cancel" on the Google consent screen (error=access_denied)
      console.warn(
        `[google-callback] no user returned. google error="${req.query.error || ""}" info=${JSON.stringify(info || {})}`
      );
      return res.redirect(`${frontendUrl}/login?error=authentication_failed`);
    }
    req.user = user;
    handleGoogleCallback(req, res);
  })(req, res, next);
});

// 404 for anything unmatched
app.use((req, res) => {
  console.warn(`[404] ${req.method} ${req.originalUrl}`);
  res.status(404).json({ message: "Route not found", code: "NOT_FOUND" });
});

// Must be last: catches anything thrown / passed to next(err)
app.use(globalErrorHandler);

app.listen(PORT, () => console.log(`Server started on port ${PORT}`));