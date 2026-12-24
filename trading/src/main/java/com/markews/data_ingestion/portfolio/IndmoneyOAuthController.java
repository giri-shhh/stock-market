package com.markews.data_ingestion.portfolio;

import java.net.URI;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.LoggerFactory;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@Tag(name = "Portfolio", description = "Owner-scoped portfolio read models and connections.")
class IndmoneyOAuthController {
    private final IndmoneyOAuth oauth;
    private final PortfolioAccess access;

    IndmoneyOAuthController(IndmoneyOAuth oauth, PortfolioAccess access) {
        this.oauth = oauth;
        this.access = access;
    }

    @Operation(summary = "Start INDmoney US holdings authorization",
            description = "Creates a short-lived INDmoney consent URL for the authenticated portfolio owner.")
    @SecurityRequirement(name = "PortfolioSession")
    @ApiResponse(responseCode = "200", description = "INDmoney authorization URL requesting portfolio read access.")
    @ApiResponse(responseCode = "401", description = "A valid Market Pulse portfolio session is required.")
    @PostMapping("/api/v1/portfolio/connections/indmoney/connect")
    ResponseEntity<IndmoneyOAuth.Authorization> start(
            @Parameter(hidden = true) @RequestHeader(name = PortfolioAccess.SESSION_HEADER, required = false) String token,
            @Parameter(description = "Configured INDmoney custody account key.") @RequestParam String account,
            HttpServletResponse response) {
        response.setHeader("Cache-Control", "no-store");
        return ResponseEntity.ok(oauth.start(access.authenticate(token), account));
    }

    @Operation(summary = "Finish INDmoney authorization", description = "Exchanges INDmoney's code against the owner-bound, one-time state.")
    @ApiResponse(responseCode = "200", description = "Authorization completes in the user's browser.")
    @ApiResponse(responseCode = "303", description = "Returns the browser to the portfolio connections view.")
    @GetMapping(IndmoneyOAuth.CALLBACK)
    ResponseEntity<Void> callback(
            @Parameter(description = "One-time state supplied to INDmoney.") @RequestParam(required = false) String state,
            @Parameter(description = "Authorization code issued by INDmoney.") @RequestParam(required = false) String code) {
        boolean connected = false;
        try {
            connected = oauth.complete(state, code);
        } catch (Exception failure) {
            if (failure instanceof InterruptedException) Thread.currentThread().interrupt();
            LoggerFactory.getLogger(IndmoneyOAuthController.class)
                    .warn("INDmoney authorization failed ({})", failure.getClass().getSimpleName());
        }
        return ResponseEntity.status(303).location(URI.create("/portfolio?tab=connections&indmoney="
                + (connected ? "connected" : "failed"))).header("Cache-Control", "no-store")
                .header("Referrer-Policy", "no-referrer").build();
    }
}
