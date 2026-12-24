package com.markews.data_ingestion.exception;

public class WhatsAppException extends RuntimeException {
    private final String code;
    public WhatsAppException(String code, String message) { super(message); this.code = code; }
    public WhatsAppException(String code, String message, Throwable cause) { super(message, cause); this.code = code; }
    public String code() { return code; }
}
