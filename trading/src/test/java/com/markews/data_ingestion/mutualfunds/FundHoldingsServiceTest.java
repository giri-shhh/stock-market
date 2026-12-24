package com.markews.data_ingestion.mutualfunds;

import static com.markews.data_ingestion.mutualfunds.MutualFundData.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.*;

import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestClient;
import org.springframework.web.server.ResponseStatusException;

class FundHoldingsServiceTest {
    private static final String URL = "https://funds.example";
    private static final String SEARCH = URL + "/v1/api/search/v3/query/global/st_query?query=sample%20fund&page=0&size=20";
    private static final String DETAIL = URL + "/v1/api/data/mf/web/v1/scheme/search/sample-fund";
    private final MutualFundStore store = mock(MutualFundStore.class);
    private final RestClient.Builder builder = RestClient.builder().baseUrl(URL);
    private final MockRestServiceServer server = MockRestServiceServer.bindTo(builder).build();
    private final FundHoldingsService service = new FundHoldingsService(store, builder.build());

    @Test
    void selectsByCodeAndPreservesTheDisclosureDateAndNegativeWeights() {
        // Re-read snapshots written before stock IDs were retained, even within the normal TTL.
        when(store.holdings(100)).thenReturn(new HoldingsCache(100, Instant.now(),
            new Holdings(100, "sample-fund", LocalDate.of(2026, 11, 30), List.of()), null));
        when(store.find(100)).thenReturn(scheme(100, "Sample Fund - Growth Option - Direct Plan", "Growth"));
        search();
        server.expect(requestTo(DETAIL)).andRespond(withSuccess("""
            {"scheme_code":"100","holdings":[
              ["100","2026-11-30","Payables","CASH","Unspecified","Cash",null,"3.0","-0.15",null,null,"payables"],
              ["100","2026-11-30","A Bank","EQUITY","Financial","Equity",null,"42.0","8.25",null,null,"a-bank-ltd"]]}
            """, MediaType.APPLICATION_JSON));

        var result = service.holdings(100);
        assertThat(result.asOf()).isEqualTo(LocalDate.of(2026, 11, 30));
        assertThat(result.items()).containsExactly(new Holding("A Bank", "Equity", "Financial", 8.25, "a-bank-ltd"),
            new Holding("Payables", "Cash", null, -0.15, null));
        verify(store).saveHoldings(argThat(value -> value.schemeCode() == 100 && value.holdings().equals(result)));
        server.verify();
    }

    @Test
    void resolvesOnlyDisclosedStocksAndChecksTheProviderIdentity() {
        var holdings = new Holdings(100, "sample-fund", LocalDate.of(2026, 11, 30),
            List.of(new Holding("A Bank", "Equity", "Financial", 8.25, "a-bank-ltd")));
        when(store.holdings(100)).thenReturn(new HoldingsCache(100, Instant.now(), holdings, true));
        var url = URL + "/v1/api/stocks_data/v1/company/search_id/a-bank-ltd";
        server.expect(requestTo(url)).andRespond(withSuccess("""
            {"header":{"searchId":"a-bank-ltd","isin":"INE001A01011","nseScriptCode":"NEWBANK"}}
            """, MediaType.APPLICATION_JSON));
        server.expect(requestTo(url)).andRespond(withSuccess("""
            {"header":{"searchId":"other-bank","isin":"INE001A01011","nseScriptCode":"NEWBANK"}}
            """, MediaType.APPLICATION_JSON));

        assertThatThrownBy(() -> service.stock(100, "undisclosed")).isInstanceOf(ResponseStatusException.class);
        assertThat(service.stock(100, "a-bank-ltd")).isEqualTo(new HoldingStock("INE001A01011", "NEWBANK"));
        assertThatThrownBy(() -> service.stock(100, "a-bank-ltd")).isInstanceOfSatisfying(ResponseStatusException.class,
            failure -> assertThat(failure.getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND));
        server.verify();
    }

    @Test
    void returnsTheVerifiedIsinForABseOnlyHoldingWithoutAnNseSymbol() {
        var holdings = new Holdings(100, "sample-fund", LocalDate.of(2026, 11, 30),
            List.of(new Holding("National Stock Exchange", "Equity", "Financial", 1.25, "nse-ltd")));
        when(store.holdings(100)).thenReturn(new HoldingsCache(100, Instant.now(), holdings, true));
        server.expect(requestTo(URL + "/v1/api/stocks_data/v1/company/search_id/nse-ltd")).andRespond(withSuccess("""
            {"header":{"searchId":"nse-ltd","isin":"INE721I01024","bseScriptCode":"544937"}}
            """, MediaType.APPLICATION_JSON));
        assertThat(service.stock(100, "nse-ltd")).isEqualTo(new HoldingStock("INE721I01024", ""));
        server.verify();
    }

    @Test
    void acceptsTheCatalogVerifiedDirectGrowthPortfolioForIdcw() {
        when(store.find(101)).thenReturn(scheme(101, "Sample Fund -Direct Plan - IDCW", "IDCW"));
        when(store.find(100)).thenReturn(scheme(100, "SAMPLE Fund - Direct Growth", "Growth"));
        search();
        server.expect(requestTo(DETAIL)).andRespond(withSuccess("""
            {"scheme_code":100,"holdings":[["100","2026-11-30","Repo","CASH",null,"Repo",null,"0","0"]]}
            """, MediaType.APPLICATION_JSON));
        assertThat(service.holdings(101).sourceSchemeCode()).isEqualTo(100);
        server.verify();
    }

    @Test
    void doesNotSubstituteASimilarlyNamedScheme() {
        when(store.find(101)).thenReturn(scheme(101, "Sample Fund - Direct IDCW", "IDCW"));
        when(store.find(100)).thenReturn(scheme(100, "Sample Fund of Funds - Direct Growth", "Growth"));
        search();
        assertThatThrownBy(() -> service.holdings(101)).isInstanceOfSatisfying(ResponseStatusException.class,
            failure -> assertThat(failure.getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND));
        verify(store, never()).saveHoldings(any());
    }

    @Test
    void rejectsRowsForAnotherSchemeInsteadOfCachingAPartialPortfolio() {
        when(store.find(100)).thenReturn(scheme(100, "Sample Fund - Direct Growth", "Growth"));
        search();
        server.expect(requestTo(DETAIL)).andRespond(withSuccess("""
            {"scheme_code":100,"holdings":[["999","2026-11-30","Repo","CASH",null,"Repo",null,"1","1"]]}
            """, MediaType.APPLICATION_JSON));
        assertThatThrownBy(() -> service.holdings(100)).isInstanceOfSatisfying(ResponseStatusException.class,
            failure -> assertThat(failure.getStatusCode()).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE));
        verify(store, never()).saveHoldings(any());
    }

    @Test
    void usesTheLastDatedPortfolioWhenRefreshFails() {
        var previous = new Holdings(100, "sample-fund", LocalDate.of(2026, 11, 30),
            List.of(new Holding("Repo", "Repo", null, 100, null)));
        when(store.holdings(100)).thenReturn(new HoldingsCache(100, Instant.now(), previous, true),
            new HoldingsCache(100, Instant.EPOCH, previous, true));
        assertThat(service.holdings(100)).isEqualTo(previous);
        when(store.find(100)).thenReturn(scheme(100, "Sample Fund - Direct Growth", "Growth"));
        server.expect(requestTo(SEARCH)).andRespond(withServerError());
        assertThat(service.holdings(100)).isEqualTo(previous);
        server.verify();
    }

    private void search() {
        server.expect(requestTo(SEARCH)).andRespond(withSuccess("""
            {"data":{"content":[{"entity_type":"Scheme","scheme_code":"99","search_id":"other"},
              {"entity_type":"Scheme","scheme_code":"100","search_id":"sample-fund"}]}}
            """, MediaType.APPLICATION_JSON));
    }

    private static Scheme scheme(int code, String name, String option) {
        return new Scheme(code, name, "Sample MF", null, null, "Equity", "Large Cap Fund", "Direct",
            option, true, null, null, null, null, null, null, null, null, null);
    }
}
