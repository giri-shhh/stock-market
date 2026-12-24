package com.markews.data_ingestion.mutualfunds;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withStatus;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

import java.time.LocalDate;
import java.util.stream.Collectors;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestClient;

class MfNavClientTest {
    private static final String URL = "https://mfnav.example";
    private final RestClient.Builder builder = RestClient.builder().baseUrl(URL);
    private final MockRestServiceServer server = MockRestServiceServer.bindTo(builder).build();
    private final MfNavClient client = new MfNavClient(builder, 120);

    @Test
    void readsEverySnapshotPageIncludingPublishedZero() {
        var date = LocalDate.parse("2026-12-04");
        var day = URL + "/api/date/" + date;
        var rows = IntStream.rangeClosed(1, 10_000).mapToObj(code -> row(code, "10.0045")).collect(Collectors.joining(","));
        server.expect(requestTo(day + "?page=1&page_size=10000")).andRespond(withSuccess(snapshot(rows, 1), MediaType.APPLICATION_JSON));
        server.expect(requestTo(day + "?page=2&page_size=10000")).andRespond(withSuccess(snapshot(row(10001, "0"), 2), MediaType.APPLICATION_JSON));

        var result = client.snapshot(date);
        assertThat(result).hasSize(10_001);
        assertThat(result.getFirst().quote().nav()).isEqualByComparingTo("10.0045");
        assertThat(result.getLast().quote().nav()).isZero();
        server.verify();
    }

    @Test
    void readsRawHistoryAndFundFactsWithoutProviderAnalytics() {
        server.expect(requestTo(URL + "/api/nav/120716?start_date=2026-12-01&page=1&page_size=10000"))
            .andRespond(withSuccess("""
                {"fund_details":{"scheme_code":120716},"data":[
                {"nav_date":"2026-12-04","nav":181.0474},{"nav_date":"2026-12-03","nav":null}],
                "total":2,"page":1,"page_size":10000}
                """, MediaType.APPLICATION_JSON));
        server.expect(requestTo(URL + "/api/funds/120716")).andRespond(withSuccess("""
            {"scheme_code":120716,"scheme_name":"Example Fund","plan_type":"Direct","option_type":"Growth",
            "scheme_launch_date":"2000-03-28","fund_structure":"Open Ended","average_aum_lakhs":2363543.31,
            "aum_period":"July - September 2026","aum_period_end":"2026-09-30","daily_metrics":{"abs_return_1y":999}}
            """, MediaType.APPLICATION_JSON));

        var history = client.history(120716, LocalDate.parse("2026-12-01"));
        assertThat(history).hasSize(1);
        assertThat(history.getFirst().nav()).isEqualByComparingTo("181.0474");
        var detail = client.detail(120716);
        assertThat(detail.facts().averageAumCrore()).isEqualByComparingTo("23635.4331");
        assertThat(detail.facts().launchDate()).isEqualTo("2000-03-28");
        assertThat(detail.listing().metadata().plan()).isEqualTo("Direct");
        server.verify();
    }

    @Test
    void sharesRetryAfterAcrossSyncAndInteractiveRequests() {
        server.expect(requestTo(URL + "/api/date/latest")).andRespond(
            withStatus(HttpStatus.TOO_MANY_REQUESTS).header("Retry-After", "60"));
        assertThatThrownBy(client::latestDate).isInstanceOf(MfNavClient.Failure.class).hasMessage("rate limited");
        assertThatThrownBy(() -> client.detail(120716)).hasMessage("waiting to retry");
        server.verify();
    }

    private static String row(int code, String nav) {
        return "{\"scheme_code\":" + code + ",\"scheme_name\":\"Test scheme\",\"nav\":" + nav + "}";
    }

    private static String snapshot(String rows, int page) {
        return "{\"nav_date\":\"2026-12-04\",\"total\":10001,\"page\":" + page + ",\"page_size\":10000,\"data\":[" + rows + "]}";
    }
}
