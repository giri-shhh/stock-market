package com.markews.data_ingestion.exception;

public final class WhatsAppExceptions {
    private WhatsAppExceptions() { }
    public static class Authentication extends WhatsAppException { public Authentication(String m) { super("WHATSAPP_AUTHENTICATION_FAILED", m); } }
    public static class InvalidRecipient extends WhatsAppException { public InvalidRecipient(String m) { super("INVALID_RECIPIENT", m); } }
    public static class RateLimit extends WhatsAppException { public RateLimit(String m) { super("WHATSAPP_RATE_LIMITED", m); } }
    public static class InvalidTemplate extends WhatsAppException { public InvalidTemplate(String m) { super("INVALID_TEMPLATE", m); } }
    public static class ApiFailure extends WhatsAppException { public ApiFailure(String m) { super("WHATSAPP_API_ERROR", m); } }
    public static class NetworkFailure extends WhatsAppException { public NetworkFailure(String m, Throwable t) { super("WHATSAPP_NETWORK_ERROR", m, t); } }
}
