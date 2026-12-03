import { createRequest, notInitialized, parameterIsMissing, parameterIsInvalid, normalizeBaseUrl, checkApiKey, pathSegment, strictBoolean, API_BULK_BASE_URL, API_BULK_ROOT_URL, uploadFilePart } from "./utils.js";

/**
 * Validation status values returned by the API (validate, validateBatch).
 * Use for comparison: response.status === ZeroBounceSDK.ZBValidateStatus.VALID
 * Unknown/future API values are not listed; compare against response.status as string.
 */
export const ZBValidateStatus = Object.freeze({
  NONE: "",
  VALID: "valid",
  INVALID: "invalid",
  CATCH_ALL: "catch-all",
  UNKNOWN: "unknown",
  SPAMTRAP: "spamtrap",
  ABUSE: "abuse",
  DO_NOT_MAIL: "do_not_mail"
});

/**
 * Validation sub-status values returned by the API (validate, validateBatch).
 * Use for comparison: response.sub_status === ZeroBounceSDK.ZBValidateSubStatus.ACCEPT_ALL
 * Unknown/future API values are not listed; compare against response.sub_status as string.
 */
export const ZBValidateSubStatus = Object.freeze({
  NONE: "",
  ANTISPAM_SYSTEM: "antispam_system",
  GREYLISTED: "greylisted",
  MAIL_SERVER_TEMPORARY_ERROR: "mail_server_temporary_error",
  FORCIBLE_DISCONNECT: "forcible_disconnect",
  MAIL_SERVER_DID_NOT_RESPOND: "mail_server_did_not_respond",
  TIMEOUT_EXCEEDED: "timeout_exceeded",
  FAILED_SMTP_CONNECTION: "failed_smtp_connection",
  MAILBOX_QUOTA_EXCEEDED: "mailbox_quota_exceeded",
  EXCEPTION_OCCURRED: "exception_occurred",
  POSSIBLE_TRAP: "possible_trap",
  ROLE_BASED: "role_based",
  GLOBAL_SUPPRESSION: "global_suppression",
  MAILBOX_NOT_FOUND: "mailbox_not_found",
  NO_DNS_ENTRIES: "no_dns_entries",
  FAILED_SYNTAX_CHECK: "failed_syntax_check",
  POSSIBLE_TYPO: "possible_typo",
  UNROUTABLE_IP_ADDRESS: "unroutable_ip_address",
  LEADING_PERIOD_REMOVED: "leading_period_removed",
  DOES_NOT_ACCEPT_MAIL: "does_not_accept_mail",
  ALIAS_ADDRESS: "alias_address",
  ROLE_BASED_CATCH_ALL: "role_based_catch_all",
  DISPOSABLE: "disposable",
  TOXIC: "toxic",
  ALTERNATE: "alternate",
  MX_FORWARD: "mx_forward",
  BLOCKED: "blocked",
  ALLOWED: "allowed",
  ACCEPT_ALL: "accept_all",
  ROLE_BASED_ACCEPT_ALL: "role_based_accept_all",
  GOLD: "gold",
  AI_AGENT_MAILBOX: "ai_agent_mailbox"
});

/**
 * Bulk {@code getfile} query parameter {@code download_type} (validation and scoring).
 * Use: {@code response.download_type === ZeroBounceSDK.ZBDownloadType.PHASE_1}
 */
export const ZBDownloadType = Object.freeze({
  PHASE_1: "phase_1",
  PHASE_2: "phase_2",
  COMBINED: "combined"
});

function isMissing(value) {
  return value == null || (typeof value === "string" && value.trim() === "");
}

function booleanText(value) {
  return value ? "true" : "false";
}

/**
 * A yes/no option, as the string "true" or "false". Used for every boolean
 * the SDK sends.
 *
 * booleanText alone would send the string "false" as "true", since any
 * non-empty string is truthy. Booleans, the strings "true" / "false" (any
 * case) and 1 / 0 are accepted; anything else is rejected rather than guessed
 * at (see strictBoolean). `fallback`, when given, stands in for null or
 * undefined.
 */
function jobBooleanText(value, name, fallback) {
  if (value == null && fallback !== undefined) return booleanText(fallback);
  return booleanText(strictBoolean(value, name));
}

function optionalColumn(value) {
  return value ? value : null;
}

/**
 * A date for the API, as the documented YYYY-MM-DD.
 *
 * A Date left unformatted stringifies to "Fri Oct 24 2026 01:00:00 GMT+0400
 * (Gulf Standard Time)". In a query string that is long, spaced and
 * parenthesised, and Cloudflare answers it with an HTML "Access denied" page
 * rather than the API answering at all. Strings pass through untouched.
 */
function apiDate(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }
  return value;
}

/**
 * The validate result with the API's "Message" also on `message`, as the type
 * declarations have described it since 3.0.0. A pending greylist_processing
 * request answers {"Message": "Greylist validation still in progress..."}.
 * "Message" itself is left in place.
 */
function withLowercaseMessage(result) {
  if (
    result &&
    typeof result === "object" &&
    !Array.isArray(result) &&
    result.message === undefined &&
    typeof result.Message === "string"
  ) {
    result.message = result.Message;
  }
  return result;
}

/** Documented filter rules and targets, checked before a request is sent. */
/**
 * The declared result types of the calls that answer a union (see
 * RESPONSE_FIELDS in response-fields.js): each field must have its type.
 */
const SCORING_RESULT = ["EmailScoringResult", "EmailScoringError"];
const SEND_FILE_RESULT = ["BulkSendFileSuccessResponse", "BulkSendFileErrorResponse"];
const FILTER_LIST_RESULT = ["FilterListItem[]", "FilterMessageResponse"];

const FILTER_RULES = ["allow", "block"];
const FILTER_TARGETS = ["email", "domain", "mx", "tld"];

/** An integer given as a number or a digit-only string, else null (never a guess: "5abc", 4.5, {}, [5], true all refuse). */
function wholeSeconds(value) {
  if (typeof value === "number") return Number.isInteger(value) ? value : null;
  if (typeof value === "string" && /^[0-9]{1,9}$/.test(value)) return Number(value);
  return null;
}

export class ZeroBounceSDK {
  static ApiURL = Object.freeze({
    DEFAULT_API_URL: "https://api.zerobounce.net/v2",
    USA_API_URL: "https://api-us.zerobounce.net/v2",
    EU_API_URL: "https://api-eu.zerobounce.net/v2"
  });

  /** @deprecated Use top-level ZBValidateStatus for consistency */
  static ZBValidateStatus = ZBValidateStatus;
  /** @deprecated Use top-level ZBValidateSubStatus for consistency */
  static ZBValidateSubStatus = ZBValidateSubStatus;

  static ZBDownloadType = ZBDownloadType;

  /** Base URLs for APIs that do not sit under the main or bulk /v2 path. */
  static ListEvaluatorURL = Object.freeze({
    DEFAULT_URL: "https://bulkapi.zerobounce.net/v2/listevaluator",
  });

  static InboxPlacementURL = Object.freeze({
    DEFAULT_URL: "https://bulkapi.zerobounce.net/api/ipt",
  });

  static EmailFinderURL = Object.freeze({
    DEFAULT_URL: "https://bulkapi.zerobounce.net/email-finder",
  });

  static DomainSearchURL = Object.freeze({
    DEFAULT_URL: "https://bulkapi.zerobounce.net/domain-search",
  });

  /**
   * The API key lives in a private field: no property of a client holds it, so
   * no property walk, util.inspect({showHidden}), %o, JSON or structured copy
   * reaches it. Read only by the request code in this class.
   */
  #apiKey = null;

  constructor() {
    this._initialized = false;
    this._api_base_url = ZeroBounceSDK.ApiURL.DEFAULT_API_URL;
    this._list_evaluator_base_url = ZeroBounceSDK.ListEvaluatorURL.DEFAULT_URL;
    this._inbox_placement_base_url = ZeroBounceSDK.InboxPlacementURL.DEFAULT_URL;
    this._email_finder_base_url = ZeroBounceSDK.EmailFinderURL.DEFAULT_URL;
    this._domain_search_base_url = ZeroBounceSDK.DomainSearchURL.DEFAULT_URL;
    // The bulk hosts default to bulkapi.zerobounce.net (ZeroBounce documents no
    // regional bulk host) and can be set through init's options bulkBaseURL
    // and bulkRootBaseURL; every request path goes through the same
    // per-request https check as the other base URLs.
    this._bulk_urls = { v2: API_BULK_BASE_URL, root: API_BULK_ROOT_URL };
    // One warning per client: see warnOnRegionalBulkHost.
    this._regional_warning = { warned: false };
  }

  /** Prints the fields with the key masked, so `console.log` never shows it. */
  [Symbol.for("nodejs.util.inspect.custom")](depth, options, inspect) {
    const shown = { ...this, api_key: this.#apiKey == null ? null : "***" };
    return `ZeroBounceSDK ${inspect(shown, options)}`;
  }

  /**
   * @param apiKey - your private API key
   * @param apiBaseURL - your preferred API, possible values being ApiURL.DEFAULT_API_URL, ApiURL.USAAPIURL, ApiURL.EUAPIURL
   * @param options - optional base URLs: listEvaluatorBaseURL, inboxPlacementBaseURL, emailFinderBaseURL, domainSearchBaseURL, bulkBaseURL (default https://bulkapi.zerobounce.net/v2), bulkRootBaseURL (default https://bulkapi.zerobounce.net); all checked like apiBaseURL
   * */
  init(apiKey, apiBaseURL = ZeroBounceSDK.ApiURL.DEFAULT_API_URL, options = null) {
    // All or nothing: every argument is checked before any of them is stored,
    // so a call that throws leaves the client exactly as it was (a caller that
    // catches the error cannot go on with a new key and an old or http URL).
    if (apiKey == null || String(apiKey).trim() === "") {
      throw new Error("ZeroBounce: Api key parameter is missing. Please provide a valid API key.");
    }
    checkApiKey(apiKey, "Api key");
    const apiBase = normalizeBaseUrl(apiBaseURL, "apiBaseURL");
    const {
      listEvaluatorBaseURL,
      inboxPlacementBaseURL,
      emailFinderBaseURL,
      domainSearchBaseURL,
      bulkBaseURL,
      bulkRootBaseURL,
    } = options || {};
    const listEvaluatorBase = normalizeBaseUrl(
      listEvaluatorBaseURL ?? ZeroBounceSDK.ListEvaluatorURL.DEFAULT_URL,
      "listEvaluatorBaseURL"
    );
    const inboxPlacementBase = normalizeBaseUrl(
      inboxPlacementBaseURL ?? ZeroBounceSDK.InboxPlacementURL.DEFAULT_URL,
      "inboxPlacementBaseURL"
    );
    const emailFinderBase = normalizeBaseUrl(
      emailFinderBaseURL ?? ZeroBounceSDK.EmailFinderURL.DEFAULT_URL,
      "emailFinderBaseURL"
    );
    const domainSearchBase = normalizeBaseUrl(
      domainSearchBaseURL ?? ZeroBounceSDK.DomainSearchURL.DEFAULT_URL,
      "domainSearchBaseURL"
    );

    const bulkV2 = normalizeBaseUrl(bulkBaseURL ?? API_BULK_BASE_URL, "bulkBaseURL");
    const bulkRoot = normalizeBaseUrl(bulkRootBaseURL ?? API_BULK_ROOT_URL, "bulkRootBaseURL");

    this.#apiKey = apiKey;
    this._bulk_urls = { v2: bulkV2, root: bulkRoot };
    this._api_base_url = apiBase;
    this._list_evaluator_base_url = listEvaluatorBase;
    this._inbox_placement_base_url = inboxPlacementBase;
    this._email_finder_base_url = emailFinderBase;
    this._domain_search_base_url = domainSearchBase;
    this._regional_warning = { warned: false };
    this._initialized = true;
  }

  async getCredits() {
    if (!this._initialized) {
      notInitialized();
      return;
    }
    const params = {
      api_key: this.#apiKey,
    };
    const result = await createRequest({
      requestType: "GET",
      params,
      path: "/getcredits",
      apiBaseURL: this._api_base_url,
      fields: "GetCreditsResponse",
      messageFirst: true,
    });
    // The API sends Credits as a string ("12345"); zerobounce.net's example
    // sends an integer (2375323). Either way the caller gets the declared string.
    if (typeof result.Credits === "number") result.Credits = String(result.Credits);
    return result;
  }

  /**
   * @param email - email to be validated
   * @param options - options object or ip_address string for backwards compatibility
   * @param options.ip_address - IP address (optional)
   * @param options.timeout - validation timeout in seconds, 3-60 (optional). If met, the API will return unknown/greylisted.
   * @param options.activityData - when true/false, sends activity_data query param (optional)
   * @param options.verifyPlus - when true/false, sends verify_plus query param (optional)
   * @param options.method - `"POST"` for form-encoded POST (default GET)
   * */
  async validateEmail(email, options = null) {
    if (!this._initialized) {
      notInitialized();
      return;
    } else if (isMissing(email)) {
      parameterIsMissing("Email");
      return;
    }

    let ip_address;
    let timeout;
    let activityData;
    let verifyPlus;
    let domainInfo;
    let awaitDomainInfo;
    let greylistProcessing;
    let callbackUrl;
    if (typeof options === "string") {
      ip_address = options;
    } else if (options && typeof options === "object") {
      ip_address = options.ip_address;
      timeout = options.timeout;
      activityData = options.activityData;
      verifyPlus = options.verifyPlus;
      domainInfo = options.domainInfo;
      awaitDomainInfo = options.awaitDomainInfo;
      greylistProcessing = options.greylistProcessing;
      callbackUrl = options.callbackUrl;
    }

    if (timeout != null) {
      timeout = wholeSeconds(timeout);
      if (timeout == null || timeout < 3 || timeout > 60) {
        parameterIsInvalid("timeout", "Must be a whole number between 3 and 60 seconds.");
        return;
      }
    }

    const flags = {};
    if (activityData != null) flags.activity_data = jobBooleanText(activityData, "activityData");
    if (verifyPlus != null) flags.verify_plus = jobBooleanText(verifyPlus, "verifyPlus");
    if (domainInfo != null) flags.domain_info = jobBooleanText(domainInfo, "domainInfo");
    if (awaitDomainInfo != null) flags.await = jobBooleanText(awaitDomainInfo, "awaitDomainInfo");
    if (greylistProcessing != null) {
      flags.greylist_processing = jobBooleanText(greylistProcessing, "greylistProcessing");
    }

    if (callbackUrl != null && flags.greylist_processing !== "true") {
      parameterIsInvalid("callbackUrl", "Requires greylistProcessing: true.");
      return;
    }

    if (callbackUrl != null && String(callbackUrl).trim() === "") {
      parameterIsMissing("callbackUrl");
      return;
    }

    const params = {
      api_key: this.#apiKey,
      email,
    };
    if (ip_address != null) params.ip_address = ip_address;
    if (timeout != null) params.timeout = timeout;
    Object.assign(params, flags);
    if (callbackUrl != null) params.callback_url = callbackUrl;

    const usePost =
      options && typeof options === "object" && options.method === "POST";

    if (usePost) {
      return withLowercaseMessage(
        await createRequest({
          requestType: "POST",
          path: "/validate",
          fields: "EmailValidationResult",
          body: new URLSearchParams(params),
          params: {},
          apiBaseURL: this._api_base_url,
        })
      );
    }

    return withLowercaseMessage(
      await createRequest({
        requestType: "GET",
        params,
        path: "/validate",
        apiBaseURL: this._api_base_url,
        fields: "EmailValidationResult",
      })
    );
  }

  /**
   * @param startDate - The start date
   * @param endDate - The end date
   * */
  async getApiUsage(startDate, endDate) {
    if (!this._initialized) {
      notInitialized();
      return;
    } else if (isMissing(startDate)) {
      parameterIsMissing("Start date", "Format: YYYY-MM-DD");
      return;
    } else if (isMissing(endDate)) {
      parameterIsMissing("End date", "Format: YYYY-MM-DD");
      return;
    }

    const params = {
      api_key: this.#apiKey,
      start_date: apiDate(startDate),
      end_date: apiDate(endDate),
    };
    return createRequest({
      requestType: "GET",
      params,
      path: "/getapiusage",
      fields: "ApiUsageResponse",
      apiBaseURL: this._api_base_url,
    });
  }

  /**
   * @param emailBatch: an array containing a list of email objects {email_address: "example@example.com"}
   * @param options - optional timeout (10-120 seconds), activityData, verifyPlus
   * */

  async validateBatch(emailBatch, options = null) {
    if (!this._initialized) {
      notInitialized();
      return;
    } else if (emailBatch == null) {
      parameterIsMissing("Email list");
      return;
    }

    let timeout;
    let activityData;
    let verifyPlus;
    if (options && typeof options === "object") {
      timeout = options.timeout;
      activityData = options.activityData;
      verifyPlus = options.verifyPlus;
    }

    if (timeout != null) {
      timeout = wholeSeconds(timeout);
      if (timeout == null || timeout < 10 || timeout > 120) {
        parameterIsInvalid("timeout", "Must be a whole number between 10 and 120 seconds.");
        return;
      }
    }

    const body = {
      api_key: this.#apiKey,
      email_batch: emailBatch,
    };
    // LIVE: the API requires `timeout` as a JSON string ("30"). Sent as a
    // number it rejects the whole batch with the account-level
    // "Invalid API Key or your account ran out of credits" error.
    // activity_data and verify_plus stay JSON booleans, parsed as strictly as
    // every other boolean option, so "false" or "no" is never sent as given.
    if (timeout != null) body.timeout = String(timeout);
    if (activityData != null) body.activity_data = strictBoolean(activityData, "activityData");
    if (verifyPlus != null) body.verify_plus = strictBoolean(verifyPlus, "verifyPlus");
    return createRequest({
      requestType: "POST",
      path: "/validatebatch",
      fields: "ValidateBatchResponse",
      jsonBody: body,
      apiBaseURL: this._api_base_url
    });
  }

  /**
   * @param email - a valid email address
   * */
  async getEmailActivity(email) {
    if (!this._initialized) {
      notInitialized();
      return;
    } else if (isMissing(email)) {
      parameterIsMissing("Email");
      return;
    }
    const params = {
      api_key: this.#apiKey,
      email,
    };
    return createRequest({
      requestType: "GET",
      params,
      path: "/activity", 
      fields: "EmailActivityResponse",
      apiBaseURL: this._api_base_url
    });
  }

  /**
   * Real-time AI scoring for a single email (GET or POST /scoring).
   * @param email - email to score
   * @param options - optional `{ method: "POST" }` to use form-encoded POST (default GET)
   * */
  async scoreEmail(email, options = null) {
    if (!this._initialized) {
      notInitialized();
      return;
    } else if (isMissing(email)) {
      parameterIsMissing("Email");
      return;
    }

    const params = {
      api_key: this.#apiKey,
      email,
    };

    const usePost =
      options && typeof options === "object" && options.method === "POST";

    if (usePost) {
      return createRequest({
        requestType: "POST",
        path: "/scoring",
        fields: SCORING_RESULT,
        body: new URLSearchParams(params),
        params: {},
        apiBaseURL: this._api_base_url,
      });
    }

    return createRequest({
      requestType: "GET",
      params,
      path: "/scoring",
      fields: SCORING_RESULT,
      apiBaseURL: this._api_base_url,
    });
  }

  /**
   * @param file: File|Blob|Buffer|Uint8Array - The csv or txt file to be submitted (a Buffer or Uint8Array is wrapped into a Blob; a path string or a stream is refused with ZBApiError).
   * @param email_address_column: number - The column index of the email address in the file. Index starts from 1.
   * @param return_url: str or null - The URL will be used to call back when the validation is completed.
   * @param first_name_column: number or null - The column index of the first name column.
   * @param last_name_column: number or null - The column index of the last name column.
   * @param gender_column: number or null - The column index of the gender column.
   * @param ip_address_column: number or null - The IP Address the email signed up from.
   * @param has_header_row: Boolean - If the first row from the submitted file is a header row.
   * @param remove_duplicate: Boolean - If you want the system to remove duplicate emails. Always sent; defaults to false.
   * @param allowPhase2: Boolean|null - Optional. When set, sends {@code allow_phase_2} (validation bulk only; see v2 send file API).
   * */
  async sendFile({
    file,
    email_address_column,
    first_name_column = false,
    return_url = false,
    last_name_column = false,
    gender_column = false,
    ip_address_column = false,
    has_header_row = false,
    remove_duplicate = false,
    allowPhase2 = null,
  }) {
    if (!this._initialized) {
      notInitialized();
      return;
    } else if (!file) {
      parameterIsMissing("file");
      return;
    } else if (isMissing(email_address_column)) {
      parameterIsMissing("email_address_column");
      return;
    }

    const body = new FormData();
    if (return_url) {
      body.append("return_url", return_url);
    }
    if (first_name_column) {
      body.append("first_name_column", first_name_column);
    }
    if (last_name_column) {
      body.append("last_name_column", last_name_column);
    }
    if (gender_column) {
      body.append("gender_column", gender_column);
    }
    if (ip_address_column) {
      body.append("ip_address_column", ip_address_column);
    }

    body.append("email_address_column", email_address_column);
    body.append("file", ...uploadFilePart(file));
    body.append("has_header_row", jobBooleanText(has_header_row, "has_header_row", false));
    body.append("remove_duplicate", jobBooleanText(remove_duplicate, "remove_duplicate", false));
    body.append("api_key", this.#apiKey);
    if (allowPhase2 != null) {
      body.append("allow_phase_2", jobBooleanText(allowPhase2, "allowPhase2"));
    }

    return createRequest({
      requestType: "POST",
      path: "/sendfile",
      fields: SEND_FILE_RESULT,
      body,
      batch: true,
      bulkURLs: this._bulk_urls,
      apiBaseURL: this._api_base_url
    });
  }

  /**
   * Send a file for bulk email validation from a stream or Blob (e.g. in-memory CSV).
   * @param fileStreamOrBlob: File|Blob|Buffer|Uint8Array - The file data (a stream or a path string is refused with ZBApiError before sending).
   * @param fileName: string - The file name to use for the upload (e.g. "emails.csv").
   * @param options: object - Same options as sendFile (email_address_column, return_url, etc.).
   * */
  async sendFileStream(fileStreamOrBlob, fileName, {
    email_address_column,
    first_name_column = false,
    return_url = false,
    last_name_column = false,
    gender_column = false,
    ip_address_column = false,
    has_header_row = false,
    remove_duplicate = false,
    allowPhase2 = null,
  } = {}) {
    if (!this._initialized) {
      notInitialized();
      return;
    } else if (!fileStreamOrBlob) {
      parameterIsMissing("fileStreamOrBlob");
      return;
    } else if (isMissing(fileName)) {
      parameterIsMissing("fileName");
      return;
    } else if (isMissing(email_address_column)) {
      parameterIsMissing("email_address_column");
      return;
    }

    const body = new FormData();
    if (return_url) body.append("return_url", return_url);
    if (first_name_column) body.append("first_name_column", first_name_column);
    if (last_name_column) body.append("last_name_column", last_name_column);
    if (gender_column) body.append("gender_column", gender_column);
    if (ip_address_column) body.append("ip_address_column", ip_address_column);
    body.append("email_address_column", email_address_column);
    body.append("file", ...uploadFilePart(fileStreamOrBlob, fileName, "fileStreamOrBlob"));
    body.append("has_header_row", jobBooleanText(has_header_row, "has_header_row", false));
    body.append("remove_duplicate", jobBooleanText(remove_duplicate, "remove_duplicate", false));
    body.append("api_key", this.#apiKey);
    if (allowPhase2 != null) {
      body.append("allow_phase_2", jobBooleanText(allowPhase2, "allowPhase2"));
    }

    return createRequest({
      requestType: "POST",
      path: "/sendfile",
      fields: SEND_FILE_RESULT,
      body,
      batch: true,
      bulkURLs: this._bulk_urls,
      apiBaseURL: this._api_base_url
    });
  }

  /**
   * @param file: File|Blob|Buffer|Uint8Array - The csv or txt file to be submitted (a Buffer or Uint8Array is wrapped into a Blob; a path string or a stream is refused with ZBApiError).
   * @param email_address_column: number - The column index of the email address in the file. Index starts from 1.
   * @param return_url: str or null - The URL will be used to call back when the validation is completed.
   * @param has_header_row: Boolean - If the first row from the submitted file is a header row.
   * @param remove_duplicate: Boolean - If you want the system to remove duplicate emails. Always sent; defaults to false.
   * */
  async sendScoringFile({
    file,
    email_address_column,
    return_url = false,
    has_header_row = false,
    remove_duplicate = false,
  }) {
    if (!this._initialized) {
      notInitialized();
      return;
    } else if (!file) {
      parameterIsMissing("file: File");
      return;
    } else if (isMissing(email_address_column)) {
      parameterIsMissing("email_address_column: number");
      return;
    }

    const body = new FormData();

    if (return_url) {
      body.append("return_url", return_url);
    }

    body.append("file", ...uploadFilePart(file));
    body.append("email_address_column", email_address_column);
    body.append("has_header_row", jobBooleanText(has_header_row, "has_header_row", false));
    body.append("api_key", this.#apiKey);
    body.append("remove_duplicate", jobBooleanText(remove_duplicate, "remove_duplicate", false));

    return createRequest({
      requestType: "POST",
      path: "/scoring/sendfile",
      fields: SEND_FILE_RESULT,
      body,
      batch: true,
      bulkURLs: this._bulk_urls,
      apiBaseURL: this._api_base_url
    });
  }

  /**
   * Send a file for bulk email scoring from a stream or Blob.
   * @param fileStreamOrBlob: File|Blob|Buffer|Uint8Array
   * @param fileName: string - e.g. "emails.csv"
   * @param options: object - email_address_column, return_url, has_header_row, remove_duplicate
   * */
  async sendScoringFileStream(fileStreamOrBlob, fileName, {
    email_address_column,
    return_url = false,
    has_header_row = false,
    remove_duplicate = false,
  } = {}) {
    if (!this._initialized) {
      notInitialized();
      return;
    } else if (!fileStreamOrBlob) {
      parameterIsMissing("fileStreamOrBlob");
      return;
    } else if (isMissing(fileName)) {
      parameterIsMissing("fileName");
      return;
    } else if (isMissing(email_address_column)) {
      parameterIsMissing("email_address_column");
      return;
    }

    const body = new FormData();
    if (return_url) body.append("return_url", return_url);
    body.append("file", ...uploadFilePart(fileStreamOrBlob, fileName, "fileStreamOrBlob"));
    body.append("email_address_column", email_address_column);
    body.append("has_header_row", jobBooleanText(has_header_row, "has_header_row", false));
    body.append("api_key", this.#apiKey);
    body.append("remove_duplicate", jobBooleanText(remove_duplicate, "remove_duplicate", false));

    return createRequest({
      requestType: "POST",
      path: "/scoring/sendfile",
      fields: SEND_FILE_RESULT,
      body,
      batch: true,
      bulkURLs: this._bulk_urls,
      apiBaseURL: this._api_base_url
    });
  }

  async _getStatusUtil(fileId, path, { bulkRoot = false, baseURL = null, fields = "ValidationFileStatusResponse" } = {}) {
    if (!this._initialized) {
      notInitialized();
      return;
    } else if (isMissing(fileId)) {
      parameterIsMissing("File id");
      return;
    }

    const params = {
      api_key: this.#apiKey,
      file_id: fileId,
    };
    return createRequest({
      requestType: "GET",
      params,
      path,
      batch: true,
      bulkURLs: this._bulk_urls,
      bulkBase: bulkRoot ? "root" : "v2",
      apiBaseURL: this._api_base_url,
      baseURL,
      fields,
      requireFileStatusKnownField: true,
    });
  }

  async _sendBulkRootFormPost(path, fields) {
    const params = {
      api_key: this.#apiKey,
      ...fields,
    };
    return createRequest({
      requestType: "POST",
      path,
      fields: "S3BulkJobResponse",
      body: new URLSearchParams(params),
      params: {},
      batch: true,
      bulkURLs: this._bulk_urls,
      bulkBase: "root",
      apiBaseURL: this._api_base_url,
    });
  }

  /**
   * @param fileId - the id of a previously submitted and accepted file
   * */
  async getFileStatus(fileId) {
    return this._getStatusUtil(fileId, "/filestatus");
  }

  /**
   * @param fileId - the id of a previously submitted and accepted file
   * */
  async getScoringFileStatus(fileId) {
    return this._getStatusUtil(fileId, "/scoring/filestatus", { fields: "ScoringFileStatusResponse" });
  }

  async _getFileUtil(fileId, path, scoring = false, getFileOptions = null, { bulkRoot = false, baseURL = null } = {}) {
    if (!this._initialized) {
      notInitialized();
      return;
    } else if (isMissing(fileId)) {
      parameterIsMissing("File id");
      return;
    }
    const params = {
      api_key: this.#apiKey,
      file_id: fileId,
    };
    if (getFileOptions != null && typeof getFileOptions === "object") {
      if (getFileOptions.downloadType != null) {
        params.download_type = getFileOptions.downloadType;
      }
      if (!scoring && getFileOptions.activityData != null) {
        params.activity_data = jobBooleanText(getFileOptions.activityData, "activityData");
      }
    }
    return createRequest({
      requestType: "GET",
      params,
      path,
      batch: true,
      bulkURLs: this._bulk_urls,
      bulkBase: bulkRoot ? "root" : "v2",
      returnText: true,
      scoring, 
      apiBaseURL: this._api_base_url,
      baseURL
    });
  }

  /**
   * @param fileId - the id of a previously submitted and accepted file
   * @param getFileOptions - optional {@code downloadType} ({@link ZBDownloadType} values) and {@code activityData} (validation only)
   * */
  async getFile(fileId, getFileOptions = null) {
    return this._getFileUtil(fileId, "/getfile", false, getFileOptions);
  }

  /**
   * @param fileId - the id of a previously submitted and accepted file
   * @param getFileOptions - optional {@code downloadType}; {@code activityData} is not sent for scoring getfile
   * */
  async getScoringFile(fileId, getFileOptions = null) {
    return this._getFileUtil(fileId, "/scoring/getfile", true, getFileOptions);
  }

  async _deleteFileUtil(fileId, path, scoring = false, { bulkRoot = false, baseURL = null } = {}) {
    if (!this._initialized) {
      notInitialized();
      return;
    } else if (isMissing(fileId)) {
      parameterIsMissing("File id");
      return;
    }
    const params = {
      api_key: this.#apiKey,
      file_id: fileId,
    };
    return createRequest({
      requestType: "GET",
      params,
      path,
      batch: true,
      bulkURLs: this._bulk_urls,
      bulkBase: bulkRoot ? "root" : "v2",
      scoring, 
      apiBaseURL: this._api_base_url,
      baseURL,
      fields: "BulkFileDeletedResponse",
    });
  }

  async _sendBulkRootMultipartFile(path, { file, fileName = null, fields = {}, baseURL = null }) {
    const body = new FormData();
    for (const [key, value] of Object.entries(fields)) {
      if (value == null) continue;
      body.append(key, typeof value === "boolean" ? booleanText(value) : value);
    }
    body.append("file", ...uploadFilePart(file, fileName));
    body.append("api_key", this.#apiKey);
    return createRequest({
      requestType: "POST",
      path,
      fields: SEND_FILE_RESULT,
      body,
      batch: true,
      bulkURLs: this._bulk_urls,
      bulkBase: "root",
      apiBaseURL: this._api_base_url,
      baseURL,
    });
  }

  /**
   * @param fileId - the id of a previously submitted and accepted file
   * */
  async deleteFile(fileId) {
    return this._deleteFileUtil(fileId, "/deletefile");
  }

  /**
   * @param fileId - the id of a previously submitted and accepted file
   * */
  async deleteScoringFile(fileId) {
    return this._deleteFileUtil(fileId, "/scoring/deletefile", true);
  }

  // BULK EMAIL FINDER (emailFinderBaseURL, by default
  // bulkapi.zerobounce.net/email-finder)

  /**
   * Submit a file to the bulk email finder. POST /email-finder/sendfile
   *
   * The API needs a name to work from: either {@code first_name_column} or
   * {@code full_name_column}. As with every optional column, {@code 0} and
   * {@code false} mean "leave this field out", so neither counts as given.
   * */
  async sendEmailFinderFile({
    file,
    domain_column,
    first_name_column = false,
    last_name_column = false,
    middle_name_column = false,
    full_name_column = false,
    has_header_row = false,
  }) {
    if (!this._initialized) {
      notInitialized();
      return;
    } else if (!file) {
      parameterIsMissing("file");
      return;
    } else if (isMissing(domain_column)) {
      parameterIsMissing("domain_column");
      return;
    } else if (!first_name_column && !full_name_column) {
      parameterIsMissing("first_name_column", "Send first_name_column or full_name_column.");
      return;
    }
    return this._sendBulkRootMultipartFile("/sendfile", {
      file,
      baseURL: this._email_finder_base_url,
      fields: {
        domain_column,
        first_name_column: optionalColumn(first_name_column),
        last_name_column: optionalColumn(last_name_column),
        middle_name_column: optionalColumn(middle_name_column),
        full_name_column: optionalColumn(full_name_column),
        has_header_row: jobBooleanText(has_header_row, "has_header_row", false),
      },
    });
  }

  /**
   * Submit a stream or Blob to the bulk email finder. POST /email-finder/sendfile
   *
   * Takes {@code first_name_column} or {@code full_name_column}, as
   * {@link sendEmailFinderFile} does.
   * */
  async sendEmailFinderFileStream(fileStreamOrBlob, fileName, {
    domain_column,
    first_name_column = false,
    last_name_column = false,
    middle_name_column = false,
    full_name_column = false,
    has_header_row = false,
  } = {}) {
    if (!this._initialized) {
      notInitialized();
      return;
    } else if (!fileStreamOrBlob) {
      parameterIsMissing("fileStreamOrBlob");
      return;
    } else if (isMissing(fileName)) {
      parameterIsMissing("fileName");
      return;
    } else if (isMissing(domain_column)) {
      parameterIsMissing("domain_column");
      return;
    } else if (!first_name_column && !full_name_column) {
      parameterIsMissing("first_name_column", "Send first_name_column or full_name_column.");
      return;
    }
    return this._sendBulkRootMultipartFile("/sendfile", {
      file: fileStreamOrBlob,
      fileName,
      baseURL: this._email_finder_base_url,
      fields: {
        domain_column,
        first_name_column: optionalColumn(first_name_column),
        last_name_column: optionalColumn(last_name_column),
        middle_name_column: optionalColumn(middle_name_column),
        full_name_column: optionalColumn(full_name_column),
        has_header_row: jobBooleanText(has_header_row, "has_header_row", false),
      },
    });
  }

  async getEmailFinderFileStatus(fileId) {
    return this._getStatusUtil(fileId, "/filestatus", {
      bulkRoot: true,
      baseURL: this._email_finder_base_url,
    });
  }

  async getEmailFinderFile(fileId) {
    return this._getFileUtil(fileId, "/getfile", false, null, {
      bulkRoot: true,
      baseURL: this._email_finder_base_url,
    });
  }

  async deleteEmailFinderFile(fileId) {
    return this._deleteFileUtil(fileId, "/deletefile", false, {
      bulkRoot: true,
      baseURL: this._email_finder_base_url,
    });
  }

  // BULK DOMAIN SEARCH (domainSearchBaseURL, by default
  // bulkapi.zerobounce.net/domain-search)

  async sendDomainSearchFile({
    file,
    domain_column,
    has_header_row = false,
  }) {
    if (!this._initialized) {
      notInitialized();
      return;
    } else if (!file) {
      parameterIsMissing("file");
      return;
    } else if (isMissing(domain_column)) {
      parameterIsMissing("domain_column");
      return;
    }
    return this._sendBulkRootMultipartFile("/sendfile", {
      file,
      baseURL: this._domain_search_base_url,
      fields: { domain_column, has_header_row: jobBooleanText(has_header_row, "has_header_row", false) },
    });
  }

  async sendDomainSearchFileStream(fileStreamOrBlob, fileName, {
    domain_column,
    has_header_row = false,
  } = {}) {
    if (!this._initialized) {
      notInitialized();
      return;
    } else if (!fileStreamOrBlob) {
      parameterIsMissing("fileStreamOrBlob");
      return;
    } else if (isMissing(fileName)) {
      parameterIsMissing("fileName");
      return;
    } else if (isMissing(domain_column)) {
      parameterIsMissing("domain_column");
      return;
    }
    return this._sendBulkRootMultipartFile("/sendfile", {
      file: fileStreamOrBlob,
      fileName,
      baseURL: this._domain_search_base_url,
      fields: { domain_column, has_header_row: jobBooleanText(has_header_row, "has_header_row", false) },
    });
  }

  async getDomainSearchFileStatus(fileId) {
    return this._getStatusUtil(fileId, "/filestatus", {
      bulkRoot: true,
      baseURL: this._domain_search_base_url,
    });
  }

  async getDomainSearchFile(fileId) {
    return this._getFileUtil(fileId, "/getfile", false, null, {
      bulkRoot: true,
      baseURL: this._domain_search_base_url,
    });
  }

  async deleteDomainSearchFile(fileId) {
    return this._deleteFileUtil(fileId, "/deletefile", false, {
      bulkRoot: true,
      baseURL: this._domain_search_base_url,
    });
  }

  // LIST EVALUATOR (bulkapi.zerobounce.net/v2/listevaluator/)

  async sendListEvaluatorFile({ file, email_address_column }) {
    if (!this._initialized) {
      notInitialized();
      return;
    } else if (!file) {
      parameterIsMissing("file");
      return;
    } else if (isMissing(email_address_column)) {
      parameterIsMissing("email_address_column");
      return;
    }
    const body = new FormData();
    body.append("file", ...uploadFilePart(file));
    body.append("email_address_column", email_address_column);
    body.append("api_key", this.#apiKey);
    return createRequest({
      requestType: "POST",
      path: "/",
      fields: "ListEvaluatorSubmitResponse",
      body,
      apiBaseURL: this._list_evaluator_base_url,
    });
  }

  async sendListEvaluatorFileStream(fileStreamOrBlob, fileName, { email_address_column } = {}) {
    if (!this._initialized) {
      notInitialized();
      return;
    } else if (!fileStreamOrBlob) {
      parameterIsMissing("fileStreamOrBlob");
      return;
    } else if (isMissing(fileName)) {
      parameterIsMissing("fileName");
      return;
    } else if (isMissing(email_address_column)) {
      parameterIsMissing("email_address_column");
      return;
    }
    const body = new FormData();
    body.append("file", ...uploadFilePart(fileStreamOrBlob, fileName, "fileStreamOrBlob"));
    body.append("email_address_column", email_address_column);
    body.append("api_key", this.#apiKey);
    return createRequest({
      requestType: "POST",
      path: "/",
      fields: "ListEvaluatorSubmitResponse",
      body,
      apiBaseURL: this._list_evaluator_base_url,
    });
  }

  async getListEvaluatorResult(fileId) {
    if (!this._initialized) {
      notInitialized();
      return;
    } else if (isMissing(fileId)) {
      parameterIsMissing("File id");
      return;
    }
    const params = { api_key: this.#apiKey };
    return createRequest({
      requestType: "GET",
      params,
      path: `/${encodeURIComponent(fileId)}/`,
      fields: "ListEvaluatorResultResponse",
      apiBaseURL: this._list_evaluator_base_url,
      messageOnlyExempt: true,
    });
  }

  /**
   * Submit a finished evaluation for validation. POST /v2/send-evaluated-file/
   *
   * LIVE: this takes the list evaluator's `file_id` as a form field, not a file
   * upload as the docs describe — an upload is rejected with
   * "file_id: This field is required". It returns a new validation job's
   * file_id, which answers "File cannot be found" for a short while after it is
   * accepted.
   *
   * @param fileId - the file_id returned by the list evaluator
   */
  async sendEvaluatedFile(fileId) {
    if (!this._initialized) {
      notInitialized();
      return;
    }
    const id = typeof fileId === "object" && fileId !== null ? fileId.file_id : fileId;
    if (isMissing(id)) {
      parameterIsMissing("File id");
      return;
    }
    const body = new FormData();
    body.append("api_key", this.#apiKey);
    body.append("file_id", String(id));
    return createRequest({
      requestType: "POST",
      path: "/send-evaluated-file/",
      fields: "ListEvaluatorSubmitResponse",
      body,
      batch: true,
      bulkURLs: this._bulk_urls,
      secrets: [this.#apiKey],
      apiBaseURL: this._api_base_url,
      regionalWarningState: this._regional_warning,
    });
  }

  // CUSTOM FILTERS (main API /v2/filters/*)

  async addFilter({ rule, target, value }) {
    if (!this._initialized) {
      notInitialized();
      return;
    } else if (isMissing(rule)) {
      parameterIsMissing("rule");
      return;
    } else if (!FILTER_RULES.includes(rule)) {
      parameterIsInvalid("rule", `Must be one of ${FILTER_RULES.join(", ")}.`);
      return;
    } else if (isMissing(target)) {
      parameterIsMissing("target");
      return;
    } else if (!FILTER_TARGETS.includes(target)) {
      parameterIsInvalid("target", `Must be one of ${FILTER_TARGETS.join(", ")}.`);
      return;
    } else if (isMissing(value)) {
      parameterIsMissing("value");
      return;
    }
    const params = {
      api_key: this.#apiKey,
      rule,
      target,
      value,
    };
    return createRequest({
      requestType: "POST",
      path: "/filters/add",
      fields: "FilterMessageResponse",
      body: new URLSearchParams(params),
      params: {},
      apiBaseURL: this._api_base_url,
      messageOnlyExempt: true,
    });
  }

  async listFilters(options = null) {
    if (!this._initialized) {
      notInitialized();
      return;
    }
    const params = { api_key: this.#apiKey };
    const usePost =
      options && typeof options === "object" && options.method === "POST";
    if (usePost) {
      return createRequest({
        requestType: "POST",
        path: "/filters/list",
        fields: FILTER_LIST_RESULT,
        body: new URLSearchParams(params),
        params: {},
        apiBaseURL: this._api_base_url,
        shape: "objectOrArray",
        messageOnlyExempt: true,
      });
    }
    return createRequest({
      requestType: "GET",
      params,
      path: "/filters/list",
      fields: FILTER_LIST_RESULT,
      apiBaseURL: this._api_base_url,
      shape: "objectOrArray",
      messageOnlyExempt: true,
    });
  }

  async deleteFilter({ rule, target, value }) {
    if (!this._initialized) {
      notInitialized();
      return;
    } else if (isMissing(rule)) {
      parameterIsMissing("rule");
      return;
    } else if (!FILTER_RULES.includes(rule)) {
      parameterIsInvalid("rule", `Must be one of ${FILTER_RULES.join(", ")}.`);
      return;
    } else if (isMissing(target)) {
      parameterIsMissing("target");
      return;
    } else if (!FILTER_TARGETS.includes(target)) {
      parameterIsInvalid("target", `Must be one of ${FILTER_TARGETS.join(", ")}.`);
      return;
    } else if (isMissing(value)) {
      parameterIsMissing("value");
      return;
    }
    const params = {
      api_key: this.#apiKey,
      rule,
      target,
      value,
    };
    return createRequest({
      requestType: "POST",
      path: "/filters/delete",
      fields: "FilterMessageResponse",
      body: new URLSearchParams(params),
      params: {},
      apiBaseURL: this._api_base_url,
      messageOnlyExempt: true,
    });
  }


  // AMAZON S3 BULK HELPERS (bulkapi root)

  async listS3files({ bucket = null, search = null } = {}) {
    if (!this._initialized) {
      notInitialized();
      return;
    }
    const params = { api_key: this.#apiKey };
    if (bucket != null) params.bucket = bucket;
    if (search != null) params.search = search;
    return createRequest({
      requestType: "GET",
      params,
      path: "/listS3files",
      fields: "S3ListFileEntry[]",
      batch: true,
      bulkURLs: this._bulk_urls,
      bulkBase: "root",
      apiBaseURL: this._api_base_url,
      shape: "array",
    });
  }

  /** Validate a file in your Amazon S3 bucket. POST /validateS3file */
  async validateS3file(options) {
    return this._bulkRootFileJob("/validateS3file", options || {});
  }

  /** Score a file in your Amazon S3 bucket. POST /scoreS3file */
  async scoreS3file(options) {
    return this._bulkRootFileJob("/scoreS3file", options || {});
  }

  /**
   * Export a validated or scored file back to Amazon S3. POST /exportS3file
   *
   * Without export_bucket the output bucket from your ZeroBounce settings is
   * used, as exportSFTPfile does with export_path.
   * */
  async exportS3file({ file_id, export_bucket = null } = {}) {
    if (!this._initialized) {
      notInitialized();
      return;
    }
    if (isMissing(file_id)) {
      parameterIsMissing("file_id");
      return;
    }
    if (export_bucket != null && String(export_bucket).trim() === "") {
      parameterIsMissing("export_bucket");
      return;
    }
    const fields = { file_id };
    if (export_bucket != null) fields.export_bucket = export_bucket;
    return this._sendBulkRootFormPost("/exportS3file", fields);
  }


  /**
   * One of the eight documented S3 / SFTP file jobs on the bulkapi root.
   *
   * LIVE: `return_url` is required, although the docs mark it optional —
   * without it the API answers "Provided return URL is not permitted: None".
   * `file_name` is required for every job including validateSFTPfile, which
   * the docs also mark optional ("file_name: This field is required").
   * All three are checked here so no request goes out without them.
   *
   * The documented set of fields is file_name, has_header_row,
   * remove_duplicates and return_url, and nothing else goes out.
   *
   * The documented success is {success, message} with no file ID.
   */
  async _bulkRootFileJob(path, { file_name, has_header_row, remove_duplicates, return_url }) {
    if (!this._initialized) {
      notInitialized();
      return;
    }
    if (isMissing(file_name) || String(file_name).trim() === "") {
      parameterIsMissing("file_name");
      return;
    }
    if (has_header_row == null) {
      parameterIsMissing("has_header_row");
      return;
    }
    if (isMissing(return_url) || String(return_url).trim() === "") {
      parameterIsMissing("return_url", "The API rejects a job without it.");
      return;
    }

    const fields = {
      file_name,
      has_header_row: jobBooleanText(has_header_row, "has_header_row"),
      return_url,
    };
    if (remove_duplicates != null) {
      fields.remove_duplicates = jobBooleanText(remove_duplicates, "remove_duplicates");
    }
    return this._sendBulkRootFormPost(path, fields);
  }

  /** Run the email finder on a file in your Amazon S3 bucket. POST /emailFinderS3file */
  async emailFinderS3file(options) {
    return this._bulkRootFileJob("/emailFinderS3file", options || {});
  }

  /** Run domain search on a file in your Amazon S3 bucket. POST /domainSearchS3file */
  async domainSearchS3file(options) {
    return this._bulkRootFileJob("/domainSearchS3file", options || {});
  }

  // SFTP / FTP BULK (bulkapi root)
  // The server, path and protocol come from your ZeroBounce settings.

  /**
   * Validate a file from your SFTP/FTP server. POST /validateSFTPfile
   *
   * LIVE: file_name is required here too, although the docs mark it optional.
   * */
  async validateSFTPfile(options) {
    return this._bulkRootFileJob("/validateSFTPfile", options || {});
  }

  /** Score a file from your SFTP/FTP server. POST /scoreSFTPfile */
  async scoreSFTPfile(options) {
    return this._bulkRootFileJob("/scoreSFTPfile", options || {});
  }

  /** Run the email finder on a file from your SFTP/FTP server. POST /emailFinderSFTPfile */
  async emailFinderSFTPfile(options) {
    return this._bulkRootFileJob("/emailFinderSFTPfile", options || {});
  }

  /** Run domain search on a file from your SFTP/FTP server. POST /domainSearchSFTPfile */
  async domainSearchSFTPfile(options) {
    return this._bulkRootFileJob("/domainSearchSFTPfile", options || {});
  }

  /**
   * Export a validated or scored file back to your SFTP/FTP server. POST /exportSFTPfile
   *
   * Without export_path the path from your ZeroBounce settings is used.
   * */
  async exportSFTPfile({ file_id, export_path = null } = {}) {
    if (!this._initialized) {
      notInitialized();
      return;
    }
    if (isMissing(file_id)) {
      parameterIsMissing("file_id");
      return;
    }
    if (export_path != null && String(export_path).trim() === "") {
      parameterIsMissing("export_path");
      return;
    }
    const fields = { file_id };
    if (export_path != null) fields.export_path = export_path;
    return this._sendBulkRootFormPost("/exportSFTPfile", fields);
  }

  // INBOX PLACEMENT TESTER (bulkapi.zerobounce.net/api/ipt)
  // The API key goes in an Authorization: Bearer header and bodies are JSON with camelCase fields.

  _iptRequest(requestType, path, { params = null, jsonBody = null, emptyIsSuccess = false, shape = "object", fields = null } = {}) {
    return createRequest({
      requestType,
      path,
      params,
      jsonBody,
      emptyIsSuccess,
      shape,
      fields,
      // Documented auth for this API is a Bearer header, not an api_key query.
      bearerToken: this.#apiKey,
      secrets: [this.#apiKey],
      apiBaseURL: this._api_base_url,
      baseURL: this._inbox_placement_base_url,
      regionalWarningState: this._regional_warning,
      messageOnlyExempt: true,
    });
  }

  /** Seed providers available for new tests. GET /providers */
  async getInboxPlacementProviders() {
    if (!this._initialized) {
      notInitialized();
      return;
    }
    return this._iptRequest("GET", "/providers", { fields: "InboxPlacementProvidersResponse" });
  }

  /** Supported test types and the default one. GET /test-types */
  async getInboxPlacementTestTypes() {
    if (!this._initialized) {
      notInitialized();
      return;
    }
    // Typed `unknown`: any JSON is the answer.
    return this._iptRequest("GET", "/test-types", { shape: "json" });
  }

  /**
   * Create an inbox placement test. POST /test
   *
   * @param options.name - unique test name, at most 64 characters (required)
   * @param options.testType - 1 (Email, needs senderEmail), 2 (Unique ID) or 3 (Auto Alias)
   * @param options.senderEmail - the From address to match; required when testType is 1
   * @param options.providerIds - use every active seed of these providers
   * @param options.seedIds - use these seed mailboxes
   * @param options.providers - [{ id, maxSeeds }] to cap seeds per provider (maxSeeds >= 1)
   * @param options.webhookUrl - where the finished result is posted
   * */
  async createInboxPlacementTest({
    name,
    testType = null,
    senderEmail = null,
    providerIds = null,
    seedIds = null,
    providers = null,
    webhookUrl = null,
  } = {}) {
    if (!this._initialized) {
      notInitialized();
      return;
    }
    if (isMissing(name)) {
      parameterIsMissing("name");
      return;
    }
    if (String(name).length > 64) {
      parameterIsInvalid("name", "Must be at most 64 characters.");
      return;
    }
    if (testType != null && ![1, 2, 3].includes(testType)) {
      parameterIsInvalid("testType", "Must be 1, 2 or 3.");
      return;
    }
    if (testType === 1 && isMissing(senderEmail)) {
      parameterIsMissing("senderEmail", "Required when testType is 1.");
      return;
    }
    for (const provider of providers || []) {
      if (!provider || typeof provider !== "object" || provider.id == null) {
        parameterIsInvalid("providers", "Each entry needs an id.");
        return;
      }
      if (provider.maxSeeds != null && provider.maxSeeds < 1) {
        parameterIsInvalid("providers", "maxSeeds must be at least 1.");
        return;
      }
    }

    const body = { name };
    if (testType != null) body.testType = testType;
    if (senderEmail != null) body.senderEmail = senderEmail;
    if (providerIds != null) body.providerIds = providerIds;
    if (seedIds != null) body.seedIds = seedIds;
    if (providers != null) body.providers = providers;
    if (webhookUrl != null) body.webhookUrl = webhookUrl;
    return this._iptRequest("POST", "/test", { jsonBody: body, fields: "InboxPlacementTestCreated" });
  }

  /** A test and its placement results. GET /test/{id} */
  async getInboxPlacementTest(testId) {
    if (!this._initialized) {
      notInitialized();
      return;
    }
    if (isMissing(testId)) {
      parameterIsMissing("testId");
      return;
    }
    return this._iptRequest("GET", `/test/${encodeURIComponent(String(testId).trim())}`, {
      fields: "InboxPlacementTestResult",
    });
  }

  /**
   * List tests, newest first. GET /tests
   *
   * @param options.status - "running" or "finished"
   * @param options.createdAfter - ISO 8601 date or datetime
   * @param options.createdBefore - ISO 8601 date or datetime
   * @param options.page - page number, from 1
   * @param options.pageSize - tests per page, 1 to 100
   * */
  async listInboxPlacementTests({
    status = null,
    createdAfter = null,
    createdBefore = null,
    page = null,
    pageSize = null,
  } = {}) {
    if (!this._initialized) {
      notInitialized();
      return;
    }
    if (status != null && !["running", "finished"].includes(status)) {
      parameterIsInvalid("status", "Must be running or finished.");
      return;
    }
    if (page != null && page < 1) {
      parameterIsInvalid("page", "Must be at least 1.");
      return;
    }
    if (pageSize != null && (pageSize < 1 || pageSize > 100)) {
      parameterIsInvalid("pageSize", "Must be between 1 and 100.");
      return;
    }

    const params = {};
    if (status != null) params.status = status;
    if (createdAfter != null) params.createdAfter = createdAfter;
    if (createdBefore != null) params.createdBefore = createdBefore;
    if (page != null) params.page = page;
    if (pageSize != null) params.page_size = pageSize;
    return this._iptRequest("GET", "/tests", { params, shape: "json" });
  }

  /** Delete a finished test. DELETE /test/{id}. Resolves to {} on an empty 2xx (204 No Content). */
  async deleteInboxPlacementTest(testId) {
    if (!this._initialized) {
      notInitialized();
      return;
    }
    if (isMissing(testId)) {
      parameterIsMissing("testId");
      return;
    }
    // A 204 No Content (or an empty 200) is a success: it resolves to {}.
    return this._iptRequest("DELETE", `/test/${encodeURIComponent(String(testId).trim())}`, {
      emptyIsSuccess: true,
      fields: "InboxPlacementTestDeleted",
    });
  }

  /** The webhook URL saved on this API key. GET /webhook */
  async getInboxPlacementWebhook() {
    if (!this._initialized) {
      notInitialized();
      return;
    }
    return this._iptRequest("GET", "/webhook", { fields: "InboxPlacementWebhookResponse" });
  }

  /** Save the URL finished results are posted to. PUT /webhook */
  async setInboxPlacementWebhook(webhookUrl) {
    if (!this._initialized) {
      notInitialized();
      return;
    }
    if (isMissing(webhookUrl)) {
      parameterIsMissing("webhookUrl");
      return;
    }
    return this._iptRequest("PUT", "/webhook", { jsonBody: { webhookUrl }, shape: "json" });
  }

  // EMAIL FINDER

  /**
   * @param domain str - domain of the email address
   * @param first_name str or null - first name (optional)
   * @param middle_name str or null - middle name
   * @param last_name str or null - last name
   * */
  async findEmailByDomain({
    domain, 
    first_name, 
    middle_name = null, 
    last_name = null
  }) {
    return this._findEmail({
      domain: domain,
      first_name: first_name,
      middle_name: middle_name,
      last_name: last_name
    });
  }

  /**
   * @param company_name str - company name of the email address
   * @param first_name str or null - first name (optional)
   * @param middle_name str or null - middle name
   * @param last_name str or null - last name
   * */
  async findEmailByCompanyName({
    company_name, 
    first_name, 
    middle_name = null, 
    last_name = null
  }) {
    return this._findEmail({
      company_name: company_name,
      first_name: first_name,
      middle_name: middle_name,
      last_name: last_name
    });
  }

  async _findEmail({
    domain = null,
    company_name = null,
    first_name = null,
    middle_name = null,
    last_name = null
  }) {
    if (!this._initialized) {
      notInitialized();
      return;
    } else if (isMissing(domain) && isMissing(company_name)) {
      parameterIsMissing("domain");
      parameterIsMissing("company_name");
      return;
    }

    // first_name is optional: /guessformat answers a domain-only request with
    // the domain's format, so an unset name is left out rather than rejected.
    const params = {
      api_key: this.#apiKey,
    };
    if (!isMissing(first_name)) params.first_name = first_name;
    if (!isMissing(middle_name)) params.middle_name = middle_name;
    if (!isMissing(last_name)) params.last_name = last_name;

    if (domain != null) {
      params["domain"] = domain;
    } else if (company_name != null) {
      params["company_name"] = company_name;
    }

    return createRequest({
      requestType: "GET",
      params,
      path: "/guessformat",
      fields: "EmailFinderResponse",
      apiBaseURL: this._api_base_url,
    });
  }


  // DOMAIN SEARCH

  /**
   * @param domain str - domain name
   * */
  async findEmailFormatByDomain({
    domain
  }) {
    return this._findEmailFormat({
      domain: domain
    });
  }

  /**
   * @param company_name str - company name
   * */
  async findEmailFormatByCompanyName({
    company_name
  }) {
    return this._findEmailFormat({
      company_name: company_name
    });
  }

  async _findEmailFormat({
    domain = null,
    company_name = null
  }) {
    if (!this._initialized) {
      notInitialized();
      return;
    } else if (isMissing(domain) && isMissing(company_name)) {
      parameterIsMissing("domain");
      parameterIsMissing("company_name");
      return;
    }

    const params = {
      api_key: this.#apiKey
    };

    if (domain != null) {
      params["domain"] = domain;
    } else if (company_name != null) {
      params["company_name"] = company_name;
    }

    return createRequest({
      requestType: "GET",
      params,
      path: "/guessformat",
      fields: "DomainFormatResponse",
      apiBaseURL: this._api_base_url,
    });
  }


  /**
   * @deprecated Use findEmail for Email Finder API, or findEmailFormat for Domain Search API.
   * @param domain str - domain of the email address
   * @param first_name str or null - first name
   * @param middle_name str or null - middle name
   * @param last_name str or null - last name
   * */
  async guessFormat ({
    domain, 
    first_name = null, 
    middle_name = null, 
    last_name = null
  }) {
    console.warn("guessFormat() is deprecated. Use findEmail for Email Finder API, or findEmailFormat for Domain Search API.");
    if (!this._initialized) {
      notInitialized();
      return;
    } else if (isMissing(domain)) {
      parameterIsMissing("domain");
      return;
    }

    const params = {
      api_key: this.#apiKey,
      domain: domain,
    };
    if (!isMissing(first_name)) params.first_name = first_name;
    if (!isMissing(middle_name)) params.middle_name = middle_name;
    if (!isMissing(last_name)) params.last_name = last_name;

    return createRequest({
      requestType: "GET",
      params,
      path: "/guessformat",
      fields: ["EmailFinderResponse", "DomainFormatResponse"],
      apiBaseURL: this._api_base_url,
    });
  }
}
