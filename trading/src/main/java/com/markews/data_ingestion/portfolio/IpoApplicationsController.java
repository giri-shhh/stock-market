package com.markews.data_ingestion.portfolio;

import java.util.List;

import com.markews.data_ingestion.upstox.UpstoxIpos;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.ModelAttribute;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/api/v1/portfolio")
@Tag(name = "IPOs", description = "Read-only Indian IPO data sourced from Upstox.")
@SecurityRequirement(name = "PortfolioSession")
@ApiResponse(responseCode = "401", description = "A valid Market Pulse portfolio session is required.")
class IpoApplicationsController {
    private final PortfolioAccess access;
    private final UpstoxIpos ipos;

    IpoApplicationsController(PortfolioAccess access, UpstoxIpos ipos) {
        this.access = access;
        this.ipos = ipos;
    }

    @ModelAttribute("owner")
    PortfolioAccess.Owner owner(@RequestHeader(name = PortfolioAccess.SESSION_HEADER, required = false) String token,
                                HttpServletResponse response) {
        response.setHeader("Cache-Control", "private, no-store");
        return access.authenticate(token);
    }

    @GetMapping("/ipo-accounts")
    @Operation(summary = "List IPO accounts", description = "Read the Upstox account identifiers configured for the current portfolio owner.")
    @ApiResponse(responseCode = "200", description = "Account identifiers available for IPO applications.")
    List<String> accounts(@Parameter(hidden = true) @ModelAttribute(name = "owner", binding = false) PortfolioAccess.Owner owner) {
        return upstoxAccounts(owner).stream().map(connection -> connection.account().key()).toList();
    }

    @GetMapping("/ipo-applications")
    @Operation(summary = "List IPO applications", description = "Read a private page of IPO applications for one connected Upstox account.")
    @ApiResponse(responseCode = "200", description = "Application status, mandate status, bid quantities and allotted shares.")
    @ApiResponse(responseCode = "404", description = "The account is unavailable to the current portfolio owner.")
    @ApiResponse(responseCode = "412", description = "The Upstox connection requires reconnection.")
    UpstoxIpos.Page<UpstoxIpos.Application> applications(
            @Parameter(hidden = true) @ModelAttribute(name = "owner", binding = false) PortfolioAccess.Owner owner,
            @Parameter(description = "Account identifier returned by the IPO accounts endpoint.") @RequestParam String account,
            @Parameter(description = "Page number starting at one.") @RequestParam(defaultValue = "1") int page,
            @Parameter(description = "Records per page, from 1 to 30.") @RequestParam(defaultValue = "10") int records) {
        var connection = upstoxAccounts(owner).stream().filter(item -> item.account().key().equals(account)).findFirst()
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Upstox account unavailable."));
        String credential = access.credential(connection.tokenEnv());
        if (!credential.isEmpty() && access.owners().stream().filter(other -> !other.id().equals(owner.id()))
                .flatMap(other -> upstoxAccounts(other).stream())
                .anyMatch(other -> credential.equals(access.credential(other.tokenEnv())))) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Upstox IPO access requires an owner-specific connection.");
        }
        return ipos.applications(credential, page, records);
    }

    private static List<PortfolioAccess.Connection> upstoxAccounts(PortfolioAccess.Owner owner) {
        return owner.accounts().stream().filter(connection -> connection.provider() == PortfolioData.Broker.UPSTOX).toList();
    }
}
