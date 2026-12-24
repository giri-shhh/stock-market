package com.markews.data_ingestion.ipo;

import static com.markews.data_ingestion.ipo.DocumentFailure.Code.*;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.DigestInputStream;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Arrays;
import java.util.HexFormat;

import org.apache.pdfbox.io.IOUtils;
import org.apache.pdfbox.io.RandomAccessReadBufferedFile;
import org.apache.pdfbox.pdfparser.PDFParser;
import org.apache.pdfbox.pdmodel.encryption.InvalidPasswordException;
import org.springframework.stereotype.Component;

@Component
@DocumentsEnabled
class PdfValidation {
    record Result(long size, int pages, String checksum) {}

    private final IpoDocumentProperties properties;

    PdfValidation(IpoDocumentProperties properties) {
        this.properties = properties;
    }

    Result validate(Path file) throws IOException {
        long size = Files.size(file);
        if (size == 0) throw new DocumentFailure(EMPTY_DOCUMENT);
        if (size > properties.download().maxFileSize().toBytes()) throw new DocumentFailure(FILE_TOO_LARGE);
        try (var source = new RandomAccessReadBufferedFile(file.toFile())) {
            byte[] signature = new byte[5];
            source.readFully(signature);
            if (!Arrays.equals(signature, new byte[]{'%', 'P', 'D', 'F', '-'}))
                throw new DocumentFailure(INVALID_PDF);
            source.seek(0);
            var parser = new PDFParser(source, "", null, null, IOUtils.createTempFileOnlyStreamCache());
            try (var pdf = parser.parse(false)) {
                if (pdf.isEncrypted()) throw new DocumentFailure(ENCRYPTED_PDF);
                int count = pdf.getNumberOfPages();
                if (count < 1) throw new DocumentFailure(EMPTY_DOCUMENT);
                if (count > properties.validation().maxPages()) throw new DocumentFailure(INVALID_PDF);
                int actual = 0;
                for (var page : pdf.getPages()) {
                    if (++actual > count || page == null) throw new DocumentFailure(INVALID_PDF);
                }
                if (actual != count) throw new DocumentFailure(INVALID_PDF);
                return new Result(size, count, checksum(Files.newInputStream(file)));
            }
        } catch (DocumentFailure failure) {
            throw failure;
        } catch (InvalidPasswordException protectedFile) {
            throw new DocumentFailure(ENCRYPTED_PDF);
        } catch (IOException | RuntimeException invalid) {
            throw new DocumentFailure(INVALID_PDF);
        }
    }

    static String checksum(InputStream stream) throws IOException {
        try (stream) {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            new DigestInputStream(stream, digest).transferTo(OutputStream.nullOutputStream());
            return HexFormat.of().formatHex(digest.digest());
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException(impossible);
        }
    }
}
