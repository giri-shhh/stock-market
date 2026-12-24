package com.markews.data_ingestion.exception;

import com.markews.data_ingestion.dto.WhatsAppResponses;
import jakarta.validation.ConstraintViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

@RestControllerAdvice
public class WhatsAppExceptionHandler {
    @ExceptionHandler(WhatsAppException.class)
    ResponseEntity<WhatsAppResponses.Envelope<Void>> handle(WhatsAppException e) {
        HttpStatus status = switch (e.code()) {
            case "WHATSAPP_AUTHENTICATION_FAILED" -> HttpStatus.UNAUTHORIZED;
            case "INVALID_RECIPIENT", "INVALID_TEMPLATE" -> HttpStatus.BAD_REQUEST;
            case "WHATSAPP_RATE_LIMITED" -> HttpStatus.TOO_MANY_REQUESTS;
            case "WHATSAPP_NETWORK_ERROR" -> HttpStatus.BAD_GATEWAY;
            default -> HttpStatus.BAD_GATEWAY;
        };
        return ResponseEntity.status(status).body(failure(e.code(), e.getMessage()));
    }
    @ExceptionHandler({MethodArgumentNotValidException.class, ConstraintViolationException.class})
    ResponseEntity<WhatsAppResponses.Envelope<Void>> validation(Exception e) {
        return ResponseEntity.badRequest().body(failure("VALIDATION_ERROR", "Request validation failed"));
    }
    private static WhatsAppResponses.Envelope<Void> failure(String code, String detail) {
        return new WhatsAppResponses.Envelope<>(false, "Unable to send WhatsApp message", null,
                new WhatsAppResponses.Envelope.Error(code, detail));
    }
}
