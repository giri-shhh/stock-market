package com.markews.data_ingestion.ipo;

import com.markews.data_ingestion.observability.MarketMetrics;

import static com.markews.data_ingestion.ipo.DocumentFailure.Code.*;
import static org.springframework.http.HttpHeaders.*;

import java.io.IOException;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.Locale;
import java.util.Set;
import java.util.function.BiConsumer;
import java.util.regex.Pattern;

import jakarta.annotation.PreDestroy;
import org.apache.hc.client5.http.SystemDefaultDnsResolver;
import org.apache.hc.client5.http.config.ConnectionConfig;
import org.apache.hc.client5.http.config.RequestConfig;
import org.apache.hc.client5.http.impl.async.HttpAsyncClients;
import org.apache.hc.client5.http.impl.nio.PoolingAsyncClientConnectionManagerBuilder;
import org.apache.hc.core5.util.Timeout;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.io.buffer.DataBufferUtils;
import org.springframework.http.client.reactive.HttpComponentsClientHttpConnector;
import org.springframework.stereotype.Component;
import org.springframework.web.reactive.function.BodyExtractors;
import org.springframework.web.reactive.function.client.ClientResponse;
import org.springframework.web.reactive.function.client.WebClient;
import reactor.core.publisher.Mono;
import reactor.core.scheduler.Schedulers;

@Component
@DocumentsEnabled
class ProspectusClient {
    @Autowired(required = false)
    void observe(MarketMetrics metrics) {
        client = metrics.observe(client, metrics.prospectus);
    }

    private static final String SEBI = "www.sebi.gov.in";
    private static final Pattern VIEWER = Pattern.compile(
            "(?is)<iframe\\b[^>]{0,1024}?\\bsrc\\s*=\\s*['\"]([^'\"<>]{1,2048})['\"]");
    record Response(String etag, String modified, boolean unchanged, String location) {}
    private WebClient client;
    private final IpoDocumentProperties.Download config;
    private final HttpComponentsClientHttpConnector connector;

    @Autowired
    ProspectusClient(IpoDocumentProperties properties) {
        this(properties.download(), connector(properties.download()));
    }

    ProspectusClient(IpoDocumentProperties.Download config, HttpComponentsClientHttpConnector connector) {
        this.config = config;
        this.connector = connector;
        client = WebClient.builder().clientConnector(connector).build();
    }

    @PreDestroy
    void close() throws IOException {
        connector.close();
    }

    private static HttpComponentsClientHttpConnector connector(IpoDocumentProperties.Download config) {
        var manager = PoolingAsyncClientConnectionManagerBuilder.create()
                .setDefaultConnectionConfig(ConnectionConfig.custom()
                        .setConnectTimeout(Timeout.of(config.connectTimeout()))
                        .setSocketTimeout(Timeout.of(config.responseTimeout())).build())
                .setDnsResolver(new SystemDefaultDnsResolver() {
                    @Override
                    public InetAddress[] resolve(String host) throws UnknownHostException {
                        // Check the addresses actually used to connect, including on subsequent DNS resolutions.
                        var answers = super.resolve(host);
                        for (var address : answers) {
                            if (!publicAddress(address)) throw (UnknownHostException) new UnknownHostException("Disallowed address")
                                    .initCause(new DocumentFailure(UNTRUSTED_HOST));
                        }
                        return answers;
                    }
                }).build();
        return new HttpComponentsClientHttpConnector(HttpAsyncClients.custom().setConnectionManager(manager)
                .disableCookieManagement().disableAuthCaching().disableAutomaticRetries().disableRedirectHandling()
                .setDefaultRequestConfig(RequestConfig.custom().setAuthenticationEnabled(false)
                        .setResponseTimeout(Timeout.of(config.responseTimeout())).build()).build());
    }

    static boolean publicAddress(InetAddress address) {
        if (address.isAnyLocalAddress() || address.isLoopbackAddress() || address.isSiteLocalAddress()
                || address.isLinkLocalAddress() || address.isMulticastAddress()) return false;
        byte[] b = address.getAddress();
        int first = b[0] & 255, second = b[1] & 255;
        if (b.length == 16) return (first & 224) == 32 && !(first == 32 && (second == 2
                || (second == 1 && (b[2] == 0 || (b[2] == 13 && b[3] == (byte) 184)))));
        return first != 0 && first < 224 && !(first == 100 && second >= 64 && second < 128)
                && !(first == 192 && second == 0) && !(first == 198 && (second == 18 || second == 19 || second == 51))
                && !(first == 203 && second == 0 && b[2] == 113);
    }

    URI trusted(URI uri) {
        if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getHost() == null || uri.getRawUserInfo() != null
                || (uri.getPort() != -1 && uri.getPort() != 443)
                || (uri.getFragment() != null && !uri.getFragment().matches("page=[1-9][0-9]*")))
            throw new DocumentFailure(INVALID_URL);
        String host = uri.getHost().toLowerCase(Locale.ROOT);
        if (!host.matches("[a-z0-9.-]+[a-z]") || !config.allowedHosts().contains(host))
            throw new DocumentFailure(UNTRUSTED_HOST);
        if ("assets.upstox.com".equals(host) && (!uri.getRawPath().startsWith("/ipo/documents/")
                || !uri.getPath().matches("/ipo/documents/[a-zA-Z0-9_ ./()~-]+(?i:\\.pdf)") || uri.getPath().contains("..")))
            throw new DocumentFailure(UNTRUSTED_HOST);
        return uri.getFragment() == null ? uri : URI.create(uri.toString().split("#", 2)[0]);
    }

    static boolean filing(URI uri) {
        return SEBI.equalsIgnoreCase(uri.getHost()) && uri.getRawPath().startsWith("/filings/public-issues/")
                && uri.getRawPath().endsWith(".html");
    }

    private URI source(URI uri) {
        uri = trusted(uri);
        if (!SEBI.equalsIgnoreCase(uri.getHost()) || !"/web/".equals(uri.getRawPath())) return uri;
        var query = uri.getRawQuery();
        if (query == null || !query.startsWith("file=")) throw new DocumentFailure(INVALID_URL);
        String path = query.substring(5).split("&", 2)[0];
        if (path.startsWith("%") || path.regionMatches(true, 0, "https%3a", 0, 8))
            path = org.springframework.web.util.UriUtils.decode(path, StandardCharsets.UTF_8);
        return attachment(uri.resolve(path.replace(" ", "%20")));
    }

    private URI attachment(URI target) {
        target = trusted(target);
        if (!SEBI.equalsIgnoreCase(target.getHost()) || !target.getRawPath().startsWith("/sebi_data/")
                || target.getPath().contains("..") || !target.getPath().toLowerCase(Locale.ROOT).endsWith(".pdf"))
            throw new DocumentFailure(INVALID_URL);
        return target;
    }

    private String embeddedPdf(URI filing, String html) {
        // Only follow the primary embedded viewer. Nearby links often refer to an abridged document.
        var matcher = VIEWER.matcher(html);
        while (matcher.find()) {
            var src = filing.resolve(matcher.group(1).replace("&amp;", "&").replace(" ", "%20"));
            if (SEBI.equalsIgnoreCase(src.getHost()) && ("/web/".equals(src.getRawPath())
                    || src.getRawPath().startsWith("/sebi_data/"))) return attachment(source(src)).toASCIIString();
        }
        throw new DocumentFailure(INVALID_PDF);
    }

    Response download(String url, IpoDocument previous, Path path, BiConsumer<Long, Long> progress) {
        try {
            URI uri = source(URI.create(url));
            for (int redirects = 0; ; redirects++) {
                boolean conditional = previous != null && previous.sourceUrl().equals(url)
                        && (previous.etag() != null || previous.lastModified() != null);
                var request = client.get().uri(uri).header(ACCEPT_ENCODING, "identity");
                URI current = uri;
                if (conditional && !filing(current) && previous.etag() != null) request.header(IF_NONE_MATCH, previous.etag());
                if (conditional && !filing(current) && previous.lastModified() != null) request.header(IF_MODIFIED_SINCE, previous.lastModified());
                var result = request.exchangeToMono(response -> read(response, conditional && !filing(current), path, progress, current))
                        .block(config.responseTimeout().plus(config.connectTimeout()));
                if (result.location() == null) return result;
                if (redirects >= config.maxRedirects()) throw new DocumentFailure(HTTP_ERROR);
                uri = source(uri.resolve(result.location()));
            }
        } catch (IllegalArgumentException invalid) {
            throw new DocumentFailure(INVALID_URL);
        } catch (RuntimeException error) {
            throw DocumentFailure.classify(error, NETWORK_ERROR);
        }
    }

    private Mono<Response> read(ClientResponse response, boolean conditional, Path path, BiConsumer<Long, Long> progress, URI uri) {
        int status = response.statusCode().value();
        var headers = response.headers().asHttpHeaders();
        String etag = headers.getFirst(ETAG), modified = headers.getFirst(LAST_MODIFIED);
        if (status == 304 && conditional) return Mono.just(new Response(etag, modified, true, null));
        if (Set.of(301, 302, 303, 307, 308).contains(status) && headers.getFirst(LOCATION) != null)
            return Mono.just(new Response(null, null, false, headers.getFirst(LOCATION)));
        if (status != 200) return Mono.error(new DocumentFailure(status == 429 ? RATE_LIMITED : HTTP_ERROR,
                status == 429 || status == 404 || status == 408 || status >= 500, retryAfter(headers.getFirst(RETRY_AFTER))));
        long expected = headers.getContentLength();
        long limit = config.maxFileSize().toBytes();
        if (expected > limit) return Mono.error(new DocumentFailure(FILE_TOO_LARGE));
        if (filing(uri) && !org.springframework.http.MediaType.APPLICATION_PDF.isCompatibleWith(headers.getContentType())) {
            return DataBufferUtils.join(response.body(BodyExtractors.toDataBuffers()), (int) Math.min(limit, 1048576))
                    .map(buffer -> {
                        try {
                            var html = buffer.toString(StandardCharsets.ISO_8859_1);
                            return new Response(null, null, false, embeddedPdf(uri, html));
                        } finally { DataBufferUtils.release(buffer); }
                    }).switchIfEmpty(Mono.error(new DocumentFailure(INVALID_PDF)))
                    .onErrorMap(org.springframework.core.io.buffer.DataBufferLimitException.class,
                            e -> new DocumentFailure(FILE_TOO_LARGE));
        }
        return Mono.fromCallable(() -> {
            // Closing the bridge cancels the subscription and releases any unconsumed buffers.
            try (var input = DataBufferUtils.subscriberInputStream(response.body(BodyExtractors.toDataBuffers()), 4);
                 var output = Files.newOutputStream(path)) {
                long count = 0, nextUpdate = 0;
                byte[] chunk = new byte[65536];
                while (true) {
                    int read;
                    try {
                        read = input.read(chunk);
                    } catch (IOException interrupted) {
                        throw DocumentFailure.classify(interrupted, NETWORK_ERROR);
                    }
                    if (read < 0) break;
                    count += read;
                    if (count > limit) throw new DocumentFailure(FILE_TOO_LARGE);
                    output.write(chunk, 0, read);
                    if (count >= nextUpdate) {
                        progress.accept(count, expected < 0 ? null : expected);
                        nextUpdate = count + 1048576;
                    }
                }
                if (expected >= 0 && expected != count) throw new DocumentFailure(NETWORK_ERROR, true, null);
                return new Response(etag, modified, false, null);
            } catch (IOException storage) {
                throw new DocumentFailure(STORAGE_ERROR, true, null);
            }
        }).subscribeOn(Schedulers.boundedElastic());
    }

    static Instant retryAfter(String header) {
        if (header == null) return null;
        try {
            return header.matches("[0-9]{1,10}") ? Instant.now().plusSeconds(Long.parseLong(header))
                    : ZonedDateTime.parse(header, DateTimeFormatter.RFC_1123_DATE_TIME).toInstant();
        } catch (RuntimeException invalid) {
            return null;
        }
    }
}
