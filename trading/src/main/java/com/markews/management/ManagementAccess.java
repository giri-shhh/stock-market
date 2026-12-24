package com.markews.management;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Set;

import jakarta.servlet.Filter;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.actuate.autoconfigure.web.ManagementContextConfiguration;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Profile;
import org.springframework.core.Ordered;

// Imported into the management context only. Trading uses application-specific
// owner sessions and webhook signatures, with no global SecurityFilterChain.
@ManagementContextConfiguration(proxyBeanMethods = false)
@Profile("observability")
public class ManagementAccess {
    @Bean
    FilterRegistrationBean<Filter> managementAuthentication(
            @Value("${MARKET_METRICS_TOKEN:}") String token,
            @Value("${management.endpoints.web.base-path:/actuator}") String base) {
        var probes = Set.of(base + "/health", base + "/health/liveness", base + "/health/readiness");
        byte[] expected = ("Bearer " + token).getBytes(StandardCharsets.UTF_8);
        var registration = new FilterRegistrationBean<Filter>();
        registration.addUrlPatterns(base + "/*");
        registration.setOrder(Ordered.HIGHEST_PRECEDENCE);
        registration.setFilter((request, response, chain) -> {
            var http = (HttpServletRequest) request;
            String header = http.getHeader("Authorization");
            if (probes.contains(http.getServletPath()) || (!token.isBlank() && header != null
                    && MessageDigest.isEqual(expected, header.getBytes(StandardCharsets.UTF_8)))) {
                chain.doFilter(request, response);
            } else {
                var denied = (HttpServletResponse) response;
                denied.setHeader("WWW-Authenticate", "Bearer");
                denied.setStatus(401);
            }
        });
        return registration;
    }
}
