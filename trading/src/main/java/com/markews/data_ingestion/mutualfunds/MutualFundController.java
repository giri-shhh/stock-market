package com.markews.data_ingestion.mutualfunds;

import static com.markews.data_ingestion.mutualfunds.MutualFundData.*;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import java.util.List;
import org.springframework.data.domain.Sort;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/api/v1/market/mutual-funds")
@Tag(name = "Mutual Funds", description = "Indian mutual fund schemes, daily NAV observations, and performance.")
class MutualFundController {
    private final MutualFundStore store;
    private final MutualFundService service;
    private final FundHoldingsService portfolios;

    MutualFundController(MutualFundStore store, MutualFundService service, FundHoldingsService portfolios) {
        this.store = store;
        this.service = service;
        this.portfolios = portfolios;
    }

    @GetMapping
    @Operation(summary = "Screen mutual fund schemes",
        description = "Searches the local catalog and sorts matching schemes before pagination. Missing metrics sort last.")
    @ApiResponse(responseCode = "200", description = "A page of schemes and the local catalog sync status.")
    @ApiResponse(responseCode = "400", description = "One or more filters or pagination settings are invalid.")
    Page screener(
        @Parameter(description = "Match scheme name, fund house, AMFI code, or ISIN.") @RequestParam(defaultValue = "") String q,
        @Parameter(description = "Category name, subcategory name, or provider slug.") @RequestParam(defaultValue = "") String category,
        @Parameter(description = "Direct or Regular plan.") @RequestParam(defaultValue = "") String plan,
        @Parameter(description = "Growth or IDCW option.") @RequestParam(defaultValue = "") String option,
        @Parameter(description = "Restrict to provider-classified active schemes.") @RequestParam(defaultValue = "true") boolean activeOnly,
        @Parameter(description = "Sort field: name, nav, or oneYear.") @RequestParam(defaultValue = "name") String sort,
        @Parameter(description = "Sort direction: asc or desc.") @RequestParam(defaultValue = "asc") String direction,
        @Parameter(description = "Page number starting at 1.") @RequestParam(defaultValue = "1") int page,
        @Parameter(description = "Items per page, up to 100.") @RequestParam(defaultValue = "10") int size) {
        if (q.length() > 120 || category.length() > 100 || !List.of("", "Direct", "Regular").contains(plan)
            || !List.of("", "Growth", "IDCW").contains(option) || !List.of("name", "nav", "oneYear").contains(sort)
            || !List.of("asc", "desc").contains(direction) || page < 1 || page > 100_000 || size < 1 || size > 100) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid mutual fund filters");
        }
        return store.page(q, category, plan, option, activeOnly, sort, Sort.Direction.fromString(direction), page, size);
    }

    @GetMapping("/categories")
    @Operation(summary = "List mutual fund categories",
        description = "Returns the category and subcategory filters from the last complete provider catalog sync.")
    @ApiResponse(responseCode = "200", description = "The stored category directory.")
    List<Category> categories() {
        return store.categories();
    }

    @GetMapping(value = "/{code}/holdings", params = "stock")
    @Operation(summary = "Identify a disclosed stock by its provider search ID",
        description = "With a stock search ID, returns the matching security from the scheme portfolio.")
    @ApiResponse(responseCode = "200", description = "Matching holding for the requested stock.")
    HoldingStock holdingStock(@Parameter(description = "AMFI scheme code") @PathVariable int code,
                              @Parameter(description = "Provider stock search ID") @RequestParam String stock) {
        if (code < 1) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid AMFI scheme code");
        return portfolios.stock(code, stock);
    }

    @GetMapping("/{code}/holdings")
    @Operation(summary = "Get the latest reported portfolio by descending weight",
        description = "Returns the latest disclosed holdings for a scheme, or one security when stock is supplied.")
    @ApiResponse(responseCode = "200", description = "Latest holdings or the matching stock.")
    @ApiResponse(responseCode = "404", description = "No matching portfolio is available.")
    @ApiResponse(responseCode = "503", description = "The holdings provider is unavailable.")
    Holdings holdings(@Parameter(description = "AMFI scheme code") @PathVariable int code) {
        if (code < 1) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid AMFI scheme code");
        return portfolios.holdings(code);
    }

    @GetMapping("/{code}")
    @Operation(summary = "Get a mutual fund scheme",
        description = "Returns stored fund facts, published daily NAV history in date order, and locally calculated analytics.")
    @ApiResponse(responseCode = "200", description = "The scheme detail, NAV history, performance, and available peer metrics.")
    @ApiResponse(responseCode = "404", description = "No matching AMFI scheme code was found.")
    @ApiResponse(responseCode = "503", description = "The provider could not look up an uncached scheme.")
    Detail detail(@Parameter(description = "Positive AMFI scheme code.") @PathVariable int code) {
        if (code < 1) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid AMFI scheme code");
        return service.detail(code);
    }
}
