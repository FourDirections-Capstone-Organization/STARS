using System.IO.Compression;
using System.Text;
using ClosedXML.Excel;

namespace StarsTaskDataTool;

/// <summary>
/// Builds small, real, openable files for each allowed attachment type (.pdf, .xlsx, .docx, .png).
/// Each payload starts with the magic bytes FileSignatureValidator checks (%PDF, PK\x03\x04, 89 50 4E 47),
/// so seeded attachments download and preview like user uploads. Built once and reused for every file.
/// </summary>
public sealed class AttachmentTemplateFactory
{
    private readonly Dictionary<string, byte[]> _payloads;

    public AttachmentTemplateFactory()
    {
        _payloads = new Dictionary<string, byte[]>(StringComparer.OrdinalIgnoreCase)
        {
            [".pdf"] = BuildPdf("STARS Logistics Operations Document"),
            [".xlsx"] = BuildXlsx(),
            [".docx"] = BuildDocx("STARS Logistics Operations Checklist"),
            [".png"] = BuildPng(96, 64)
        };
    }

    public IReadOnlyCollection<string> SupportedExtensions => _payloads.Keys;

    public byte[] GetPayload(string extension) =>
        _payloads.TryGetValue(extension, out var bytes)
            ? bytes
            : throw new ArgumentException($"Unsupported attachment extension '{extension}'.", nameof(extension));

    /// <summary>Same magic-byte rules as Backend FileSignatureValidator, applied to raw bytes.</summary>
    public static bool HasValidMagicBytes(string extension, ReadOnlySpan<byte> header)
    {
        static bool Starts(ReadOnlySpan<byte> h, params byte[] sig) => h.Length >= sig.Length && h[..sig.Length].SequenceEqual(sig);
        return extension.ToLowerInvariant() switch
        {
            ".pdf" => Starts(header, 0x25, 0x50, 0x44, 0x46),
            ".png" => Starts(header, 0x89, 0x50, 0x4E, 0x47),
            ".jpg" or ".jpeg" => Starts(header, 0xFF, 0xD8, 0xFF),
            ".docx" or ".xlsx" => Starts(header, 0x50, 0x4B, 0x03, 0x04),
            _ => false
        };
    }

    // ---------------------------------------------------------------- PDF (1.4, one page, valid xref)
    private static byte[] BuildPdf(string heading)
    {
        var content = $"BT /F1 18 Tf 72 740 Td ({heading}) Tj ET\n" +
                      "BT /F1 11 Tf 72 712 Td (Generated for STARS task records.) Tj ET\n";
        var objects = new[]
        {
            "<< /Type /Catalog /Pages 2 0 R >>",
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
            $"<< /Length {Encoding.ASCII.GetByteCount(content)} >>\nstream\n{content}endstream",
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"
        };

        var sb = new StringBuilder("%PDF-1.4\n");
        var offsets = new List<int>();
        for (var i = 0; i < objects.Length; i++)
        {
            offsets.Add(Encoding.ASCII.GetByteCount(sb.ToString()));
            sb.Append($"{i + 1} 0 obj\n{objects[i]}\nendobj\n");
        }
        var xrefStart = Encoding.ASCII.GetByteCount(sb.ToString());
        sb.Append($"xref\n0 {objects.Length + 1}\n0000000000 65535 f \n");
        foreach (var off in offsets) sb.Append($"{off:D10} 00000 n \n");
        sb.Append($"trailer\n<< /Size {objects.Length + 1} /Root 1 0 R >>\nstartxref\n{xrefStart}\n%%EOF\n");
        return Encoding.ASCII.GetBytes(sb.ToString());
    }

    // ---------------------------------------------------------------- XLSX (ClosedXML, already a backend dependency)
    private static byte[] BuildXlsx()
    {
        using var wb = new XLWorkbook();
        var ws = wb.AddWorksheet("Summary");
        ws.Cell(1, 1).Value = "Reference";
        ws.Cell(1, 2).Value = "Hub";
        ws.Cell(1, 3).Value = "Pieces";
        ws.Cell(1, 4).Value = "Status";
        var hubs = LogisticsTaskCatalog.Hubs;
        for (var r = 0; r < 6; r++)
        {
            ws.Cell(r + 2, 1).Value = $"LOG-{1001 + r}";
            ws.Cell(r + 2, 2).Value = hubs[r % hubs.Length];
            ws.Cell(r + 2, 3).Value = 12 + r * 7;
            ws.Cell(r + 2, 4).Value = r % 3 == 0 ? "Pending" : "Done";
        }
        ws.Row(1).Style.Font.Bold = true;
        using var ms = new MemoryStream();
        wb.SaveAs(ms);
        return ms.ToArray();
    }

    // ---------------------------------------------------------------- DOCX (minimal valid OOXML package)
    private static byte[] BuildDocx(string heading)
    {
        const string contentTypes =
            "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>" +
            "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">" +
            "<Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>" +
            "<Default Extension=\"xml\" ContentType=\"application/xml\"/>" +
            "<Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/>" +
            "</Types>";
        const string rels =
            "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>" +
            "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">" +
            "<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/>" +
            "</Relationships>";
        var items = new[] { "Documents verified against the waybill", "Signatures and dates complete", "Files uploaded to the task" };
        var paragraphs = new StringBuilder($"<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>{heading}</w:t></w:r></w:p>");
        foreach (var item in items) paragraphs.Append($"<w:p><w:r><w:t>- {item}</w:t></w:r></w:p>");
        var document =
            "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>" +
            "<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:body>" +
            paragraphs + "</w:body></w:document>";

        using var ms = new MemoryStream();
        using (var zip = new ZipArchive(ms, ZipArchiveMode.Create, leaveOpen: true))
        {
            // [Content_Types].xml first so the archive starts with a local file header (PK\x03\x04).
            AddEntry(zip, "[Content_Types].xml", contentTypes);
            AddEntry(zip, "_rels/.rels", rels);
            AddEntry(zip, "word/document.xml", document);
        }
        return ms.ToArray();
    }

    private static void AddEntry(ZipArchive zip, string name, string text)
    {
        var entry = zip.CreateEntry(name, CompressionLevel.Fastest);
        using var writer = new StreamWriter(entry.Open(), new UTF8Encoding(false));
        writer.Write(text);
    }

    // ---------------------------------------------------------------- PNG (RGB, zlib IDAT, CRC32 chunks)
    private static byte[] BuildPng(int width, int height)
    {
        var raw = new byte[height * (1 + width * 3)];
        var i = 0;
        for (var y = 0; y < height; y++)
        {
            raw[i++] = 0; // filter: none
            for (var x = 0; x < width; x++)
            {
                // Simple two-tone "label" pattern: STARS blue header band over a light body.
                var header = y < height / 4;
                raw[i++] = (byte)(header ? 30 : 236);
                raw[i++] = (byte)(header ? 64 : 240);
                raw[i++] = (byte)(header ? 175 : 245);
            }
        }

        byte[] idat;
        using (var ms = new MemoryStream())
        {
            using (var z = new ZLibStream(ms, CompressionLevel.Optimal, leaveOpen: true)) z.Write(raw);
            idat = ms.ToArray();
        }

        var ihdr = new byte[13];
        WriteBigEndian(ihdr, 0, (uint)width);
        WriteBigEndian(ihdr, 4, (uint)height);
        ihdr[8] = 8;  // bit depth
        ihdr[9] = 2;  // color type: truecolor RGB
        // compression, filter, interlace = 0

        using var png = new MemoryStream();
        png.Write(new byte[] { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A });
        WriteChunk(png, "IHDR", ihdr);
        WriteChunk(png, "IDAT", idat);
        WriteChunk(png, "IEND", Array.Empty<byte>());
        return png.ToArray();
    }

    private static void WriteChunk(Stream s, string type, byte[] data)
    {
        var len = new byte[4];
        WriteBigEndian(len, 0, (uint)data.Length);
        s.Write(len);
        var typeBytes = Encoding.ASCII.GetBytes(type);
        s.Write(typeBytes);
        s.Write(data);
        var crc = new byte[4];
        WriteBigEndian(crc, 0, Crc32(typeBytes, data));
        s.Write(crc);
    }

    private static void WriteBigEndian(byte[] buffer, int offset, uint value)
    {
        buffer[offset] = (byte)(value >> 24);
        buffer[offset + 1] = (byte)(value >> 16);
        buffer[offset + 2] = (byte)(value >> 8);
        buffer[offset + 3] = (byte)value;
    }

    private static readonly uint[] CrcTable = Enumerable.Range(0, 256).Select(n =>
    {
        var c = (uint)n;
        for (var k = 0; k < 8; k++) c = (c & 1) != 0 ? 0xEDB88320u ^ (c >> 1) : c >> 1;
        return c;
    }).ToArray();

    private static uint Crc32(byte[] type, byte[] data)
    {
        var c = 0xFFFFFFFFu;
        foreach (var b in type) c = CrcTable[(c ^ b) & 0xFF] ^ (c >> 8);
        foreach (var b in data) c = CrcTable[(c ^ b) & 0xFF] ^ (c >> 8);
        return c ^ 0xFFFFFFFFu;
    }
}
