package com.markews.data_ingestion.upstox;

import java.util.List;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.ModelAttribute;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/market/ipos")
@Tag(name = "IPOs", description = "Read-only Indian IPO tracker sourced from Upstox.")
@ApiResponse(responseCode = "412", description = "The configured Upstox OAuth connection requires reconnection.")
class IpoController {
    private final UpstoxIpos ipos;

    IpoController(UpstoxIpos ipos) {
        this.ipos = ipos;
    }

    @ModelAttribute
    void disableCaching(HttpServletResponse response) {
        response.setHeader("Cache-Control", "no-store");
    }

    @GetMapping
    @Operation(summary = "List IPOs", description = "Browse the selected lifecycle and board or search the filtered catalog across pages.")
    @ApiResponse(responseCode = "200", description = "Page of IPO summaries with totals for the selected filters.")
    UpstoxIpos.Page<UpstoxIpos.Ipo> list(
            @Parameter(description = "Lifecycle: open, upcoming, closed, listed, or all.") @RequestParam(defaultValue = "open") String status,
            @Parameter(description = "Market segment: regular for Mainboard, sme for SME. Omit for both.")
            @RequestParam(defaultValue = "") String issueType,
            @Parameter(description = "Company name, symbol or industry search.") @RequestParam(defaultValue = "") String search,
            @Parameter(description = "Page number starting at one.") @RequestParam(defaultValue = "1") int page,
            @Parameter(description = "Records per page, from 1 to 30.") @RequestParam(defaultValue = "20") int records) {
        return ipos.list(status, issueType, search, page, records);
    }

    @GetMapping("/search")
    @Operation(summary = "Search IPO issuers", description = "Ranks issuer name and symbol matches across all public lifecycle pages.")
    @ApiResponse(responseCode = "200", description = "Up to eight ranked public IPO records.")
    @ApiResponse(responseCode = "400", description = "The query exceeds the length limit.")
    List<UpstoxIpos.Ipo> search(@Parameter(description = "Case-insensitive issuer name or symbol. Omit for suggestions.")
            @RequestParam(defaultValue = "") String q) {
        return ipos.searchIssuers(q);
    }

    @GetMapping("/{id}")
    @Operation(summary = "Get IPO details", description = "Read the issuer's terms, schedule, listing price and registrar details.")
    @ApiResponse(responseCode = "200", description = "IPO details with nullable fields for unannounced terms.")
    @ApiResponse(responseCode = "404", description = "Upstox did not find the IPO.")
    UpstoxIpos.Detail detail(@Parameter(description = "IPO slug from the list response.") @PathVariable String id) {
        return ipos.detail(id);
    }
}
