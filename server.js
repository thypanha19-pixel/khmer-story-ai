import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";

dotenv.config();
const execFileAsync = promisify(execFile);
const app = express();

app.use(cors());
app.use(express.json({ limit: "25mb" }));

const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";

async function hasFfmpeg() {
  try {
    await execFileAsync("ffmpeg", ["-version"]);
    return true;
  } catch {
    return false;
  }
}

app.get("/api/health", async (_req, res) => {
  app.get("/", (_req, res) => {
  res.json({ status: "KHMER STORY AI Backend running", health: "/api/health" });
});
  const ffmpeg = await hasFfmpeg();
  res.json({
    ok: true,
    ffmpeg,
    hasGeminiKey: Boolean(GEMINI_API_KEY),
  });
});

app.post("/api/export-mp3", async (req, res) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "khmer-story-"));
  try {
    if (!GEMINI_API_KEY) {
      return res.status(400).json({ error: "Missing GEMINI_API_KEY on server" });
    }
    const ffmpegOk = await hasFfmpeg();
    if (!ffmpegOk) {
      return res.status(500).json({ error: "FFmpeg not installed on server" });
    }

    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    if (!items.length) {
      return res.status(400).json({ error: "No subtitle items provided" });
    }

    const partFiles = [];
    for (let i = 0; i < items.length; i++) {
      const text = String(items[i]?.khmer || items[i]?.text || "").trim();
      if (!text) continue;

      const ttsRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [
              {
                parts: [
                  { text: `និយាយជាភាសាខ្មែរដោយសម្លេងរៀបរាប់រឿងច្បាស់៖ ${text}` },
                ],
              },
            ],
            generationConfig: {
              responseModalities: ["AUDIO"],
              speechConfig: {
                voiceConfig: { prebuiltVoiceConfig: { voiceName: "Aoede" } },
              },
            },
          }),
        }
      );

      if (!ttsRes.ok) {
        const errText = await ttsRes.text();
        return res
          .status(502)
          .json({ error: `TTS failed at #${i + 1}: ${errText.slice(0, 200)}` });
      }

      const data = await ttsRes.json();
      const inlineData = data?.candidates?.[0]?.content?.parts?.[0]?.inlineData;
      if (!inlineData?.data) {
        return res.status(502).json({ error: `Empty TTS audio at #${i + 1}` });
      }

      const rawPath = path.join(tmpDir, `part_${String(i).padStart(4, "0")}.pcm`);
      const wavPath = path.join(tmpDir, `part_${String(i).padStart(4, "0")}.wav`);
      await fs.writeFile(rawPath, Buffer.from(inlineData.data, "base64"));

      await execFileAsync("ffmpeg", [
        "-y",
        "-f", "s16le",
        "-ar", "24000",
        "-ac", "1",
        "-i", rawPath,
        wavPath,
      ]);
      partFiles.push(wavPath);
    }

    if (!partFiles.length) {
      return res.status(400).json({ error: "No non-empty Khmer text to narrate" });
    }

    const listPath = path.join(tmpDir, "inputs.txt");
    await fs.writeFile(
      listPath,
      partFiles.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join("\n")
    );

    const outMp3 = path.join(tmpDir, "story.mp3");
    await execFileAsync("ffmpeg", [
      "-y",
      "-f", "concat",
      "-safe", "0",
      "-i", listPath,
      "-c:a", "libmp3lame",
      "-b:a", "128k",
      outMp3,
    ]);

    const mp3Buffer = await fs.readFile(outMp3);
    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Content-Disposition", 'attachment; filename="khmer-story.mp3"');
    res.send(mp3Buffer);
  } catch (err) {
    res.status(500).json({ error: err?.message || "Export failed" });
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
});

const PORT = process.env.PORT || 10000;
app.listen(PORT, () => console.log(`Backend listening on :${PORT}`));
