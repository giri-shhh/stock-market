package com.markews.data_ingestion.portfolio;

import jakarta.servlet.http.HttpServletRequest;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseCookie;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;

@RestController
@Tag(name = "Device market")
class DeviceSessionController {
    private final PortfolioAccess access;

    DeviceSessionController(PortfolioAccess access) {
        this.access = access;
    }

    @PostMapping("/api/v1/device/unlock")
    @Operation(summary = "Unlock the clock", description = "Checks the owner PIN with the existing session service and sets an HttpOnly device cookie.")
    @ApiResponse(responseCode = "204", description = "Clock session established.")
    ResponseEntity<Void> unlock(@Parameter(description = "Four-digit owner PIN.")
            @RequestHeader(PortfolioAccess.PIN_HEADER) String pin, HttpServletRequest request) {
        var session = access.unlock(pin);
        var cookie = ResponseCookie.from("mp_device", session.token()).httpOnly(true).sameSite("Strict")
                .secure(request.isSecure() || !java.util.Set.of("localhost", "127.0.0.1", "[::1]").contains(request.getServerName()))
                .path("/api/v1/device").maxAge(session.expiresInSeconds()).build();
        return ResponseEntity.noContent().header(HttpHeaders.SET_COOKIE, cookie.toString())
                .header(HttpHeaders.CACHE_CONTROL, "no-store").build();
    }
}
