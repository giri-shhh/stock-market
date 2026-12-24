package com.markews.data_ingestion.upstox;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.net.URI;
import java.util.Arrays;
import java.util.Map;
import java.util.stream.Collectors;
import java.util.stream.IntStream;

import org.junit.jupiter.api.Test;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import tools.jackson.databind.json.JsonMapper;

class UpstoxIposTest {
    private static final String ROOT = "/api/v1/market/ipos";
    private static final String TOKEN = "test-oauth";
    private final JsonMapper json = JsonMapper.builder().build();
    private final UpstoxClient client = mock(UpstoxClient.class);
    private final UpstoxIpos service = new UpstoxIpos(client, TOKEN);
    private final org.springframework.test.web.servlet.MockMvc http =
            MockMvcBuilders.standaloneSetup(new IpoController(service)).build();

    @Test
    void allUsesEachStatusAndPreservesRecordsAcrossStatusBoundaries() throws Exception {
        catalog(Map.of("open", 3, "upcoming", 2, "closed", 1, "listed", 4));

        http.perform(get(ROOT).param("status", "all").param("page", "2").param("records", "2"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.totalRecords").value(10))
                .andExpect(jsonPath("$.totalPages").value(5)).andExpect(jsonPath("$.page").value(2))
                .andExpect(jsonPath("$.items[0].id").value("open-3")).andExpect(jsonPath("$.items[1].id").value("upcoming-1"));
        verify(client).ipoResponse("/v2/ipos?status=open&page_number=2&records=2", TOKEN, true);
        verify(client).ipoResponse("/v2/ipos?status=upcoming&page_number=1&records=2", TOKEN, true);
        verify(client).ipoResponse("/v2/ipos?status=closed&page_number=1&records=2", TOKEN, true);
        verify(client).ipoResponse("/v2/ipos?status=listed&page_number=1&records=2", TOKEN, true);
    }

    @Test
    void searchScansBeyondFirstUpstreamPageAndPreservesBoardAndLifecycle() throws Exception {
        catalog(Map.of("listed", 32, "open", 3));

        http.perform(get(ROOT).param("status", "listed").param("issueType", "sme")
                        .param("search", "digital services").param("page", "2").param("records", "1"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.items[0].id").value("listed-32"))
                .andExpect(jsonPath("$.items[0].issueType").value("sme"))
                .andExpect(jsonPath("$.totalRecords").value(2)).andExpect(jsonPath("$.totalPages").value(2));
        verify(client).ipoResponse("/v2/ipos?status=listed&issue_type=sme&page_number=1&records=30", TOKEN, true);
        verify(client).ipoResponse("/v2/ipos?status=listed&issue_type=sme&page_number=2&records=30", TOKEN, true);

        http.perform(get(ROOT).param("issueType", "regular"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.items[0].status").value("open"));
        verify(client).ipoResponse("/v2/ipos?status=open&issue_type=regular&page_number=1&records=20", TOKEN, true);
    }

    @Test
    void globalSearchRanksEveryLifecyclePageAndReusesItsCatalog() throws Exception {
        catalog(Map.of("listed", 32, "open", 2));

        http.perform(get(ROOT + "/search").param("q", " cOmPaNy "))
                .andExpect(status().isOk()).andExpect(jsonPath("$.length()").value(8))
                .andExpect(jsonPath("$[0].id").value("listed-32"));
        http.perform(get(ROOT + "/search").param("q", "company 32"))
                .andExpect(status().isOk()).andExpect(jsonPath("$[0].id").value("listed-32"));
        http.perform(get(ROOT + "/search").param("q", "digital services"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.length()").value(0));
        verify(client, times(1)).ipoResponse("/v2/ipos?status=listed&page_number=2&records=30", TOKEN, true);
    }

    @Test
    void globalSearchPreservesTrackerAccessAndAllowsRetryAfterFailure() throws Exception {
        var path = "/v2/ipos?status=open&page_number=1&records=30";
        when(client.ipoResponse(path, TOKEN, true))
                .thenThrow(new UpstoxClient.ProviderResponse(401, 0, "UDAPI100050"));
        http.perform(get(ROOT + "/search")).andExpect(status().isPreconditionFailed())
                .andExpect(header().string("Cache-Control", "no-store"));
        catalog(Map.of("open", 1));
        http.perform(get(ROOT + "/search")).andExpect(status().isOk())
                .andExpect(jsonPath("$[0].id").value("open-1"));
    }

    @Test
    void mapsDecimalDetailsAndUsesMinimumQuantityForTheBid() throws Exception {
        when(client.ipoResponse("/v2/ipos/example", TOKEN, false)).thenReturn(json.readTree("""
                {"data":{"id":"example","name":"Example Ltd","minimum_price":11.15,"maximum_price":"12.55",
                  "status":"listed","issue_type":"regular","issue_size":15.5,"lot_size":100,"minimum_quantity":200,
                  "listing_exchange":"NSE,BSE","listing_price":15.01,"daily_start_time":"10:00:00",
                  "daily_end_time":"17:00:00","total_subscription":"1.27","rhp_url":"https://example.test/rhp.pdf",
                  "drhp_url":"javascript:alert(1)",
                  "timeline":{"application_start_date":"2026-05-21","application_end_date":"2026-05-25",
                  "allotment_date":"2026-05-27","listing_date":"2026-05-29"},
                  "registrar_info":{"name":"Skyline","website":"https://www.skylinerta.com/","email":"ipo@example.test"}}}
                """));

        http.perform(get(ROOT + "/example")).andExpect(status().isOk())
                .andExpect(jsonPath("$.ipo.minimumPrice").value("11.15"))
                .andExpect(jsonPath("$.ipo.totalSubscription").value("1.27"))
                .andExpect(jsonPath("$.ipo.biddingStart").value("2026-05-21"))
                .andExpect(jsonPath("$.lotSize").value(100)).andExpect(jsonPath("$.minimumQuantity").value(200))
                .andExpect(jsonPath("$.minimumBid").value("2510")).andExpect(jsonPath("$.issueSizeCrores").value("15.5"))
                .andExpect(jsonPath("$.allotmentDate").value("2026-05-27")).andExpect(jsonPath("$.listingDate").value("2026-05-29"))
                .andExpect(jsonPath("$.exchanges[1]").value("BSE")).andExpect(jsonPath("$.dailyStartTime").value("10:00"))
                .andExpect(jsonPath("$.listingPrice").value("15.01"))
                .andExpect(jsonPath("$.registrar.allotmentUrl").value("https://www.skylinerta.com/ipo.php"))
                .andExpect(jsonPath("$.rhpUrl").value("https://example.test/rhp.pdf")).andExpect(jsonPath("$.drhpUrl").doesNotExist());
    }

    @Test
    void treatsPlaceholdersAsMissingAndKeepsReportedZeroSubscription() throws Exception {
        when(client.ipoResponse("/v2/ipos/example", TOKEN, false)).thenReturn(json.readTree("""
                {"data":{"id":"example","minimum_price":0,"maximum_price":"0","minimum_quantity":20,
                  "total_subscription":"0.0","listing_price":0,"bidding_start_date":"TBD",
                  "registrar_info":{"website":"https://kfintech.com.example.test"}}}
                """));
        http.perform(get(ROOT + "/example")).andExpect(status().isOk())
                .andExpect(jsonPath("$.ipo.minimumPrice").doesNotExist()).andExpect(jsonPath("$.ipo.maximumPrice").doesNotExist())
                .andExpect(jsonPath("$.ipo.biddingStart").doesNotExist()).andExpect(jsonPath("$.minimumBid").doesNotExist())
                .andExpect(jsonPath("$.listingPrice").doesNotExist()).andExpect(jsonPath("$.registrar.allotmentUrl").doesNotExist())
                .andExpect(jsonPath("$.ipo.totalSubscription").value("0"));
    }

    @Test
    void validatesFiltersAndPageBeforeCallingUpstox() throws Exception {
        http.perform(get(ROOT).param("records", "31")).andExpect(status().isBadRequest());
        http.perform(get(ROOT).param("status", "other")).andExpect(status().isBadRequest());
        http.perform(get(ROOT).param("issueType", "mainboard")).andExpect(status().isBadRequest());
        http.perform(get(ROOT + "/orders")).andExpect(status().isBadRequest());
        verifyNoInteractions(client);
    }

    @Test
    void mapsAnExpiredCredentialAndMissingIpoToDistinctRecoverableStatuses() throws Exception {
        when(client.ipoResponse("/v2/ipos/example", TOKEN, false))
                .thenThrow(new UpstoxClient.ProviderResponse(401, 0, "UDAPI100050"))
                .thenThrow(new UpstoxClient.ProviderResponse(400, 0, "UDAPI100500"));
        http.perform(get(ROOT + "/example")).andExpect(status().isPreconditionFailed())
                .andExpect(header().string("Cache-Control", "no-store"));
        http.perform(get(ROOT + "/example")).andExpect(status().isNotFound());
    }

    @Test
    void mapsOrderLifecyclePaymentAndUnitsWithoutTransmittingUpi() throws Exception {
        var rows = json.readTree("""
                [
                  {"order_id":"1","status":"awaiting_mandate","order_status":"scheduled","payment_status":"pending",
                   "units_allotted":0,"upi":"sample@upi","bids":[{"quantity":50},{"quantity":100}]},
                  {"order_id":"2","order_status":"success","payment_status":"mandate_accepted","units_allotted":0},
                  {"order_id":"3","status":"ipo_allotted","units_allotted":25,"created_at":"2026-05-26T20:30:00Z"},
                  {"order_id":"4","order_status":"not_allotted","units_allotted":0},
                  {"order_id":"5","status":"new_provider_stage","payment_status":"new_mandate_stage"}
                ]
                """);
        var response = json.createObjectNode().put("status", "partial_success").set("data", rows);
        response.putObject("meta_data").putObject("page")
                .put("page_number", 2).put("total_pages", 2).put("records", 5).put("total_records", 15);
        when(client.ipoResponse("/v2/ipos/orders?page_number=2&records=10", TOKEN, true)).thenReturn(response);
        var result = service.applications(TOKEN, 2, 10);
        assertThat(result.partial()).isTrue();
        assertThat(result.items()).extracting(UpstoxIpos.Application::status)
                .containsExactly(UpstoxIpos.ApplicationStatus.AWAITING_MANDATE, UpstoxIpos.ApplicationStatus.PENDING_ALLOTMENT,
                        UpstoxIpos.ApplicationStatus.ALLOTTED, UpstoxIpos.ApplicationStatus.NOT_ALLOTTED, UpstoxIpos.ApplicationStatus.UNKNOWN);
        var wire = json.valueToTree(result);
        assertThat(wire.toString()).doesNotContain("sample@upi", "payment_status");
        assertThat(wire.at("/items/0/bidQuantities/1").asInt()).isEqualTo(100);
        assertThat(wire.at("/items/1/mandate").asText()).isEqualTo("APPROVED");
        assertThat(wire.at("/items/1/unitsAllotted").isNull()).isTrue();
        assertThat(wire.at("/items/2/unitsAllotted").asInt()).isEqualTo(25);
        assertThat(result.items().get(2).createdDate()).hasToString("2026-05-27");
        assertThat(wire.at("/items/3/unitsAllotted").isIntegralNumber()).isTrue();
    }

    private void catalog(Map<String, Integer> counts) throws Exception {
        when(client.ipoResponse(anyString(), eq(TOKEN), eq(true))).thenAnswer(call -> {
            var params = Arrays.stream(URI.create(call.getArgument(0, String.class)).getQuery().split("&"))
                    .map(pair -> pair.split("=")).collect(Collectors.toMap(pair -> pair[0], pair -> pair[1]));
            var status = params.get("status");
            int records = Integer.parseInt(params.get("records"));
            int page = Integer.parseInt(params.get("page_number"));
            int total = counts.getOrDefault(status, 0);
            var body = json.createObjectNode();
            var data = body.putArray("data");
            IntStream.rangeClosed((page - 1) * records + 1, Math.min(page * records, total)).forEach(i ->
                    data.addObject().put("id", status + "-" + i).put("name", "Company " + i).put("status", status)
                            .put("symbol", i == 32 ? "COMPANY" : "ISSUER" + i)
                            .put("industry", i > 30 ? "Digital Services" : "Consumer Food")
                            .put("issue_type", params.getOrDefault("issue_type", "regular")));
            body.putObject("meta_data").putObject("page").put("page_number", page).put("records", data.size())
                    .put("total_pages", (total + records - 1) / records).put("total_records", total);
            return body;
        });
    }
}
