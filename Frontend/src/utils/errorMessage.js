// Turn an axios error into a message the user (and you, while debugging) can act on.
// The backend replies with { message, code, reason?, hint? } - see Backend/utils/errorHandler.js.
export const getErrorMessage = (error) => {
  // Always keep the full details in the browser console for debugging
  console.error("Request failed:", {
    url: error?.config?.url,
    method: error?.config?.method,
    status: error?.response?.status,
    data: error?.response?.data,
    axiosCode: error?.code,
    message: error?.message,
  });

  if (error?.response) {
    const { status, data } = error.response;
    const base = data?.message || `Request failed with status ${status}`;
    const code = data?.code ? ` [${data.code}]` : "";
    // reason/hint are only sent when the backend has EXPOSE_ERROR_DETAILS=true
    const reason = data?.reason ? ` - ${data.reason}` : "";
    const hint = data?.hint ? ` (${data.hint})` : "";
    return `${base}${code}${reason}${hint}`;
  }

  if (error?.code === "ECONNABORTED") {
    return "The request timed out. The server may be starting up - please try again in a minute.";
  }
  if (error?.request) {
    return "Cannot reach the server (no response). It may be starting up, or the request was blocked - please try again in a minute.";
  }
  return error?.message || "Something went wrong.";
};
