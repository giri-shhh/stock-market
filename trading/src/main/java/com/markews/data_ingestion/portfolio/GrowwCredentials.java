package com.markews.data_ingestion.portfolio;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.security.GeneralSecurityException;
import java.time.Instant;
import java.util.Locale;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

import tools.jackson.databind.json.JsonMapper;

record GrowwCredentials(Mode mode, String key, String secret) {
    enum Mode {
        ACCESS_TOKEN("GROWW_ACCESS_TOKEN", null),
        API_KEY("GROWW_API_KEY", "GROWW_API_SECRET"),
        TOTP("GROWW_TOTP_TOKEN", "GROWW_TOTP_SECRET");

        final String tokenEnv;
        final String secretEnv;

        Mode(String tokenEnv, String secretEnv) {
            this.tokenEnv = tokenEnv;
            this.secretEnv = secretEnv;
        }
    }

    boolean configured() {
        return !key.isBlank() && (mode == Mode.ACCESS_TOKEN || !secret.isBlank());
    }

    String manualFingerprint() {
        return mode == Mode.ACCESS_TOKEN ? PortfolioAccess.fingerprint(key) : null;
    }

    String exchangeFingerprint() {
        return mode.name() + PortfolioAccess.fingerprint(key) + PortfolioAccess.fingerprint(secret);
    }

    String exchangeBody(JsonMapper json, Instant now) {
        var body = json.createObjectNode();
        if (mode == Mode.TOTP) {
            body.put("key_type", "totp");
            body.put("totp", totp(secret, now));
        } else {
            var timestamp = Long.toString(now.getEpochSecond());
            body.put("key_type", "approval");
            body.put("timestamp", timestamp);
            body.put("checksum", PortfolioAccess.fingerprint(secret + timestamp));
        }
        return json.writeValueAsString(body);
    }

    private static String totp(String secret, Instant now) {
        var key = decodeBase32(secret);
        var counter = ByteBuffer.allocate(Long.BYTES).putLong(now.getEpochSecond() / 30).array();
        try {
            var mac = Mac.getInstance("HmacSHA1");
            mac.init(new SecretKeySpec(key, "HmacSHA1"));
            var digest = mac.doFinal(counter);
            int offset = digest[digest.length - 1] & 0xf;
            int code = ByteBuffer.wrap(digest, offset, Integer.BYTES).getInt() & Integer.MAX_VALUE;
            return String.format(Locale.ROOT, "%06d", code % 1_000_000);
        } catch (GeneralSecurityException unavailable) {
            throw new IllegalStateException(unavailable);
        }
    }

    private static byte[] decodeBase32(String secret) {
        var normalized = secret.replaceAll("\\s+", "").toUpperCase(Locale.ROOT).replaceFirst("=+$", "");
        var bytes = new ByteArrayOutputStream();
        int buffer = 0;
        int bits = 0;
        for (int index = 0; index < normalized.length(); index++) {
            int digit = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(normalized.charAt(index));
            if (digit < 0) throw new IllegalArgumentException("Invalid Groww TOTP secret.");
            buffer = (buffer << 5) | digit;
            bits += 5;
            if (bits >= 8) {
                bits -= 8;
                bytes.write(buffer >> bits);
            }
        }
        if (bytes.size() == 0 || bits >= 5 || (buffer & ((1 << bits) - 1)) != 0) {
            throw new IllegalArgumentException("Invalid Groww TOTP secret.");
        }
        return bytes.toByteArray();
    }

    @Override
    public String toString() {
        return "GrowwCredentials[mode=" + mode + "]";
    }
}
