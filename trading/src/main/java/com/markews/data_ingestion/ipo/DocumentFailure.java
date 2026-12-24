package com.markews.data_ingestion.ipo;

import java.time.Instant;
import java.net.SocketTimeoutException;
import java.util.concurrent.TimeoutException;
import org.springframework.dao.DataAccessException;

class DocumentFailure extends RuntimeException {
    enum Code {
        NETWORK_ERROR, CONNECTION_TIMEOUT, READ_TIMEOUT, HTTP_ERROR, RATE_LIMITED, INVALID_URL,
        UNTRUSTED_HOST, FILE_TOO_LARGE, INVALID_PDF, ENCRYPTED_PDF, EMPTY_DOCUMENT,
        STORAGE_ERROR, DATABASE_ERROR, UNKNOWN_ERROR
    }

    final Code code;
    final boolean transientFailure;
    final Instant retryAfter;

    DocumentFailure(Code code) {
        this(code, false, null);
    }

    DocumentFailure(Code code, boolean transientFailure, Instant retryAfter) {
        super(code.name().replace('_', ' '));
        this.code = code;
        this.transientFailure = transientFailure;
        this.retryAfter = retryAfter;
    }

    boolean invalid() {
        return switch (code) {
            case INVALID_PDF, ENCRYPTED_PDF, EMPTY_DOCUMENT, FILE_TOO_LARGE -> true;
            default -> false;
        };
    }

    static DocumentFailure classify(Throwable error, Code fallback) {
        for (Throwable cause = error; cause != null; cause = cause.getCause()) {
            if (cause instanceof DocumentFailure failure) return failure;
            if (cause instanceof DataAccessException || cause instanceof com.mongodb.MongoException)
                return new DocumentFailure(Code.DATABASE_ERROR, true, null);
            if (cause instanceof org.apache.hc.client5.http.ConnectTimeoutException)
                return new DocumentFailure(Code.CONNECTION_TIMEOUT, true, null);
            if (cause instanceof SocketTimeoutException || cause instanceof TimeoutException)
                return new DocumentFailure(Code.READ_TIMEOUT, true, null);
        }
        return new DocumentFailure(fallback, true, null);
    }
}
