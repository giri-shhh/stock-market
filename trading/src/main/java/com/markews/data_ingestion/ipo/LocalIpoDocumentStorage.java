package com.markews.data_ingestion.ipo;

import java.io.IOException;
import java.nio.file.*;
import java.time.Instant;
import java.util.Locale;

import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.stereotype.Component;

@Component
@DocumentsEnabled
class LocalIpoDocumentStorage implements IpoDocumentStorage {
    private final IpoDocumentProperties properties;
    private final Path base;

    LocalIpoDocumentStorage(IpoDocumentProperties properties) {
        this.properties = properties;
        base = properties.storage().basePath().toAbsolutePath().normalize();
    }

    private Path checked(String key) throws IOException {
        Path path = base.resolve(key).normalize();
        if (!path.startsWith(base) || path.equals(base)) throw new IOException("Invalid storage key");
        Path current = base;
        for (Path part : base.relativize(path)) {
            current = current.resolve(part);
            if (Files.isSymbolicLink(current) || (Files.exists(current) && !current.toRealPath().startsWith(base.toRealPath())))
                throw new IOException("Unsafe storage path");
        }
        return path;
    }

    private Path file(String key) throws IOException {
        if (!key.matches("[a-z0-9][a-z0-9-]{0,159}/[a-z_]+/v[1-9][0-9]*\\.pdf"))
            throw new IOException("Invalid storage key");
        return checked(key);
    }

    public String key(String ipoId, IpoDocument.Type type, int version) {
        if (!ipoId.matches("[a-z0-9][a-z0-9-]{0,159}") || version < 1) throw new IllegalArgumentException("Invalid IPO");
        return ipoId + "/" + type.name().toLowerCase(Locale.ROOT) + "/v" + version + ".pdf";
    }

    public Path temporaryFile() throws IOException {
        return Files.createTempFile(Files.createDirectories(checked(properties.storage().temporaryDirectory())), "ipo-", ".part");
    }

    public void store(String key, Path temporaryFile) throws IOException {
        Path target = file(key);
        Files.createDirectories(target.getParent());
        // Atomic no-clobber publication. ATOMIC_MOVE alone may replace an existing file on Unix.
        try {
            Files.createLink(target, temporaryFile);
        } catch (FileAlreadyExistsException duplicate) {
            throw duplicate;
        } catch (UnsupportedOperationException | FileSystemException unsupported) {
            Files.move(temporaryFile, target);
            return;
        }
        Files.delete(temporaryFile);
    }

    public Resource retrieve(String key) throws IOException {
        return new FileSystemResource(file(key));
    }

    public boolean exists(String key) {
        try {
            return key != null && Files.isRegularFile(file(key));
        } catch (IOException error) {
            return false;
        }
    }

    public long getFileSize(String key) throws IOException {
        return Files.size(file(key));
    }

    public void cleanup() throws IOException {
        Path dir = checked(properties.storage().temporaryDirectory());
        if (!Files.isDirectory(dir)) return;
        Instant cutoff = Instant.now().minus(properties.cleanup().temporaryFileRetention());
        try (var files = Files.newDirectoryStream(dir, "ipo-*.part")) {
            for (Path path : files) {
                if (Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS)
                        && Files.getLastModifiedTime(path).toInstant().isBefore(cutoff)) Files.deleteIfExists(path);
            }
        }
    }
}
