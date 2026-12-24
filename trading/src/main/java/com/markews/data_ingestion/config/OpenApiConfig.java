package com.markews.data_ingestion.config;

import io.swagger.v3.oas.annotations.OpenAPIDefinition;
import io.swagger.v3.oas.annotations.enums.SecuritySchemeIn;
import io.swagger.v3.oas.annotations.enums.SecuritySchemeType;
import io.swagger.v3.oas.annotations.info.Info;
import io.swagger.v3.oas.annotations.security.SecurityScheme;
import org.springframework.context.annotation.Configuration;

@Configuration(proxyBeanMethods = false)
@SecurityScheme(name = "PortfolioSession", type = SecuritySchemeType.APIKEY, in = SecuritySchemeIn.HEADER,
        paramName = "X-Portfolio-Session", description = "Market Pulse session token from POST /api/v1/portfolio/unlock.")
@OpenAPIDefinition(info = @Info(
        title = "Markews Trading API",
        version = "v1",
        description = """
                Market data, owner portfolios, economic calendars, news ingestion, and WhatsApp messaging for Markews.

                Read the quote and history routes for snapshots. Use the `text/event-stream` routes
                for named server-sent events with JSON payloads. Check each response's timestamps
                and freshness fields before displaying a live price.

                Manual ingestion calls can write to storage and consume provider quota.
                WhatsApp submission calls can send real messages through the configured Meta account.
                """))
class OpenApiConfig {
}
