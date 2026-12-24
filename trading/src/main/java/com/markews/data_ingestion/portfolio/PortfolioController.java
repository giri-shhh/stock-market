package com.markews.data_ingestion.portfolio;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.List;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.http.HttpStatus;
import org.springframework.http.ProblemDetail;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.ModelAttribute;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/api/v1/portfolio")
@Tag(name = "Portfolio", description = "Owner-scoped holdings, derivative exposure, account coverage, and statement imports.")
@SecurityRequirement(name = "PortfolioSession")
@ApiResponse(responseCode = "401", description = "A valid Market Pulse portfolio session is required.")
class PortfolioController {
    private final PortfolioAccess access;
    private final PortfolioService portfolio;

    PortfolioController(PortfolioAccess access, PortfolioService portfolio) {
        this.access = access;
        this.portfolio = portfolio;
    }

    @ModelAttribute("owner")
    PortfolioAccess.Owner owner(@RequestHeader(name = PortfolioAccess.SESSION_HEADER, required = false) String token,
            HttpServletResponse response) {
        response.setHeader("Cache-Control", "no-store");
        return access.authenticate(token);
    }

    @Operation(summary = "Get the portfolio dashboard", description = "Reads holdings, exposure, summary and connection coverage together.")
    @ApiResponse(responseCode = "200", description = "Consolidated dashboard with INR values and coverage indicators.")
    @GetMapping("/dashboard")
    PortfolioService.Dashboard dashboard(@Parameter(hidden = true) @ModelAttribute(name = "owner", binding = false) PortfolioAccess.Owner owner) {
        return portfolio.dashboard(owner);
    }

    @Operation(summary = "Read portfolio totals", description = "Reports holdings and cash equity, holdings day P&L, collateral, and derivatives notional.")
    @ApiResponse(responseCode = "200", description = "Precision-preserving decimal values and partial coverage flags.")
    @GetMapping("/summary")
    PortfolioReadModel.Summary summary(@Parameter(hidden = true) @ModelAttribute(name = "owner", binding = false) PortfolioAccess.Owner owner) {
        return portfolio.dashboard(owner).summary();
    }

    @Operation(summary = "Read asset allocation", description = "Breaks down the known INR value of priced holdings by asset class.")
    @ApiResponse(responseCode = "200", description = "Invested value, allocation percentages, and price coverage.")
    @GetMapping("/allocation")
    PortfolioReadModel.Allocation allocation(@Parameter(hidden = true) @ModelAttribute(name = "owner", binding = false) PortfolioAccess.Owner owner) {
        return portfolio.dashboard(owner).allocation();
    }

    @Operation(summary = "Read holdings", description = "Returns reconciled holdings with custody account, native price, cost and FX metadata.")
    @ApiResponse(responseCode = "200", description = "Owner holdings after statement reconciliation.")
    @GetMapping("/holdings")
    List<PortfolioReadModel.HoldingView> holdings(@Parameter(hidden = true) @ModelAttribute(name = "owner", binding = false) PortfolioAccess.Owner owner) {
        return portfolio.dashboard(owner).holdings();
    }

    @Operation(summary = "Read open positions", description = "Returns open broker positions with side, quantity units, and available contract and mark data.")
    @ApiResponse(responseCode = "200", description = "Open positions with separately reported notional, premium and cash market value.")
    @GetMapping("/positions")
    List<PortfolioReadModel.PositionView> positions(@Parameter(hidden = true) @ModelAttribute(name = "owner", binding = false) PortfolioAccess.Owner owner) {
        return portfolio.dashboard(owner).positions();
    }

    @Operation(summary = "Read broker connections", description = "Lists broker and statement coverage and the last attempt and success by data scope.")
    @ApiResponse(responseCode = "200", description = "Per-custody connection methods and sync status.")
    @GetMapping("/connections")
    List<PortfolioService.ConnectionView> connections(@Parameter(hidden = true) @ModelAttribute(name = "owner", binding = false) PortfolioAccess.Owner owner) {
        return portfolio.dashboard(owner).connections();
    }

    @Operation(summary = "Read portfolio valuation history", description = "Reads recorded daily equity values with their coverage. Returns an empty list before the first valuation.")
    @ApiResponse(responseCode = "200", description = "Recorded valuations in date order.")
    @GetMapping("/history")
    List<PortfolioService.HistoryPoint> history(@Parameter(hidden = true) @ModelAttribute(name = "owner", binding = false) PortfolioAccess.Owner owner,
            @Parameter(description = "History range. Accepts 1W, 1M, 3M or 1Y.") @RequestParam(defaultValue = "3M") String range) {
        return portfolio.history(owner, range);
    }

    @Operation(summary = "Refresh broker snapshots", description = "Queries the configured read APIs and publishes each complete scope independently.")
    @ApiResponse(responseCode = "200", description = "Counts for succeeded and failed scopes or an in-progress response.")
    @PostMapping("/refresh")
    PortfolioService.RefreshResult refresh(@Parameter(hidden = true) @ModelAttribute(name = "owner", binding = false) PortfolioAccess.Owner owner,
            @Parameter(description = "Optional custody account key returned by the connections endpoint.")
            @RequestParam(required = false) String account) {
        return portfolio.refresh(owner, account);
    }

    @Operation(summary = "Preview a holdings CSV", description = "Validates each row and stages a complete statement for one custody account.",
            requestBody = @io.swagger.v3.oas.annotations.parameters.RequestBody(required = true,
                    description = "Normalized UTF-8 holdings CSV from the Market Pulse template.",
                    content = @Content(mediaType = "text/csv", schema = @Schema(type = "string"))))
    @ApiResponse(responseCode = "200", description = "Row validation, duplicate status, and a preview ID when valid.")
    @PostMapping(path = "/imports/preview", consumes = "text/csv")
    PortfolioService.Preview preview(@Parameter(hidden = true) @ModelAttribute(name = "owner", binding = false) PortfolioAccess.Owner owner,
            HttpServletRequest request) throws IOException {
        byte[] bytes = request.getInputStream().readNBytes(512_001);
        if (bytes.length > 512_000) throw new ResponseStatusException(HttpStatus.PAYLOAD_TOO_LARGE, "CSV exceeds the 512 KB limit.");
        try {
            String csv = StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(bytes)).toString();
            return portfolio.preview(owner, csv);
        } catch (CharacterCodingException badEncoding) {
            throw new IllegalArgumentException("Upload a UTF-8 holdings CSV.");
        }
    }

    @Operation(summary = "Confirm a staged statement", description = "Publishes the authenticated owner's valid preview and returns a duplicate receipt on retry.")
    @ApiResponse(responseCode = "200", description = "Receipt for a newly confirmed or previously confirmed statement.")
    @PostMapping("/imports/{id}/confirm")
    PortfolioService.Receipt confirm(@Parameter(hidden = true) @ModelAttribute(name = "owner", binding = false) PortfolioAccess.Owner owner,
            @Parameter(description = "The 64-character hexadecimal ID returned by preview.") @PathVariable String id) {
        return portfolio.confirm(owner, id);
    }

    @ExceptionHandler(IllegalArgumentException.class)
    ProblemDetail invalid(IllegalArgumentException invalid) {
        return ProblemDetail.forStatusAndDetail(HttpStatus.BAD_REQUEST, invalid.getMessage());
    }

    @ExceptionHandler(ResponseStatusException.class)
    ProblemDetail status(ResponseStatusException error) {
        return error.getBody();
    }
}
