package com.markews.data_ingestion.portfolio;

import static org.springframework.http.HttpStatus.NO_CONTENT;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.http.ProblemDetail;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/api/v1/portfolio")
@Tag(name = "Portfolio")
class PortfolioSessionController {
    private final PortfolioAccess access;

    PortfolioSessionController(PortfolioAccess access) {
        this.access = access;
    }

    @Operation(summary = "Unlock a portfolio",
            description = "Validates the owner PIN and returns a session token for portfolio reads and writes.")
    @ApiResponse(responseCode = "200", description = "Session token and lifetime in seconds.")
    @ApiResponse(responseCode = "401", description = "Invalid portfolio PIN.")
    @ApiResponse(responseCode = "429", description = "Too many failed unlock attempts.")
    @PostMapping("/unlock")
    PortfolioAccess.Unlock unlock(
            @Parameter(description = "Four-digit portfolio PIN, including any leading zeros.", required = true,
                    schema = @Schema(type = "string", pattern = "[0-9]{4}"))
            @RequestHeader(name = PortfolioAccess.PIN_HEADER, required = false) String pin,
            HttpServletResponse response) {
        response.setHeader("Cache-Control", "no-store");
        return access.unlock(pin);
    }

    @Operation(summary = "Lock a portfolio",
            description = "Revokes the supplied session token. Repeat requests are safe.")
    @ApiResponse(responseCode = "204", description = "The supplied session is closed.")
    @SecurityRequirement(name = "PortfolioSession")
    @PostMapping("/lock")
    @ResponseStatus(NO_CONTENT)
    void lock(@Parameter(hidden = true) @RequestHeader(name = PortfolioAccess.SESSION_HEADER, required = false) String token,
            HttpServletResponse response) {
        response.setHeader("Cache-Control", "no-store");
        access.lock(token);
    }

    @ExceptionHandler(ResponseStatusException.class)
    ProblemDetail status(ResponseStatusException error) {
        return error.getBody();
    }
}
