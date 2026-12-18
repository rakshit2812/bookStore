// Central error handling so every failure is logged with full detail and the
// client gets a meaningful error code instead of a bare "Internal server error".
//
// NOTE: env vars are read lazily (inside functions) because ES module imports are
// evaluated before dotenv.config() runs in index.js.

// Full error details (name, message, hint) are only sent to the client when
// EXPOSE_ERROR_DETAILS=true (or outside production). Logs always contain everything.
export const exposeDetails = () =>
  process.env.EXPOSE_ERROR_DETAILS === "true" ||
  process.env.NODE_ENV !== "production";

// Turn a MongoDB/Mongoose error into a human readable "what to check" hint.
export const diagnoseDbError = (error) => {
  const msg = String(error?.message || "");
  const name = error?.name || "";

  if (error?.code === 18 || /bad auth|authentication failed/i.test(msg)) {
    return "MongoDB authentication failed: check the username/password in MONGO_URL (special characters in the password must be URL-encoded) and that the user exists in Atlas > Database Access.";
  }
  if (/ENOTFOUND|querySrv|EAI_AGAIN/i.test(msg)) {
    return "DNS lookup for the MongoDB host failed: check the cluster hostname in MONGO_URL.";
  }
  if (/Invalid scheme|Invalid connection string|`uri` parameter/i.test(msg)) {
    return "MONGO_URL is missing or malformed: check the MONGO_URL environment variable.";
  }
  if (
    /whitelist|IP that isn't|ReplicaSetNoPrimary|Server selection timed out|ECONNREFUSED|ETIMEDOUT|buffering timed out/i.test(msg) ||
    /ServerSelectionError|NetworkError|NetworkTimeoutError/.test(name)
  ) {
    return "Cannot reach the MongoDB cluster: add 0.0.0.0/0 in Atlas > Network Access and make sure the cluster is not paused.";
  }
  return "";
};

// Map an error to an HTTP status, a stable error code and a safe public message.
export const classifyError = (error) => {
  const msg = String(error?.message || "");
  const name = error?.name || "Error";

  const dbHint = diagnoseDbError(error);
  if (
    /buffering timed out/i.test(msg) ||
    /ServerSelectionError|NetworkError|NetworkTimeoutError|PoolClearedError/.test(name) ||
    error?.code === 18
  ) {
    return {
      status: 503,
      code: error?.code === 18 ? "DATABASE_AUTH_FAILED" : "DATABASE_UNAVAILABLE",
      message: "Database is unavailable. Please try again later.",
      hint: dbHint,
    };
  }
  if (error?.code === 11000) {
    return {
      status: 409,
      code: "DUPLICATE_KEY",
      message: "A record with this value already exists.",
      hint: `Duplicate key: ${JSON.stringify(error?.keyValue || {})}`,
    };
  }
  if (name === "ValidationError") {
    return { status: 400, code: "VALIDATION_ERROR", message: msg, hint: "" };
  }
  if (name === "CastError") {
    return {
      status: 400,
      code: "INVALID_ID",
      message: `Invalid value for "${error?.path || "field"}".`,
      hint: "",
    };
  }
  if (/JWT_KEY is not defined/i.test(msg)) {
    return {
      status: 500,
      code: "CONFIG_ERROR",
      message: "Server configuration error.",
      hint: "JWT_KEY environment variable is not set on the server.",
    };
  }
  return { status: 500, code: "INTERNAL_ERROR", message: "Internal server error", hint: "" };
};

// Log an error with full context (what was running, which request, the stack trace).
export const logError = (error, context = "unknown", req) => {
  const info = classifyError(error);
  const where = req ? ` ${req.method} ${req.originalUrl}` : "";
  console.error(
    `[${new Date().toISOString()}] [ERROR] [${context}]${where} -> ${info.code} | ${error?.name || "Error"}: ${error?.message || error}` +
      (info.hint ? `\n   hint: ${info.hint}` : "") +
      // Stack traces only for unexpected errors; known classes (DB down, validation...) are already explained
      (info.status === 500 && error?.stack ? `\n${error.stack}` : "")
  );
  return info;
};

// Use in controller catch blocks: logs everything and replies with a useful error.
export const sendServerError = (res, error, context = "request") => {
  const info = logError(error, context, res.req);
  if (res.headersSent) return;

  const body = { message: info.message, code: info.code, context };
  if (exposeDetails()) {
    body.reason = `${error?.name || "Error"}: ${error?.message || String(error)}`;
    if (info.hint) body.hint = info.hint;
  }
  return res.status(info.status).json(body);
};

// Express middleware: log every request with status code and duration.
export const requestLogger = (req, res, next) => {
  const start = Date.now();
  res.on("finish", () => {
    const ms = Date.now() - start;
    const level = res.statusCode >= 500 ? "ERROR" : res.statusCode >= 400 ? "WARN" : "INFO";
    console.log(
      `[${new Date().toISOString()}] [${level}] ${req.method} ${req.originalUrl} ${res.statusCode} ${ms}ms`
    );
  });
  next();
};

// Express error-handling middleware: catches anything thrown/next(err)'d that
// no controller handled (bad JSON bodies, CORS errors, unexpected throws, ...).
// eslint-disable-next-line no-unused-vars
export const globalErrorHandler = (err, req, res, next) => {
  if (err?.type === "entity.parse.failed") {
    logError(err, "body-parser", req);
    return res.status(400).json({ message: "Invalid JSON in request body.", code: "INVALID_JSON" });
  }
  return sendServerError(res, err, "unhandled");
};
