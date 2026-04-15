const express = require("express");
const cors = require("cors");
const { exec, spawn, execSync } = require("child_process");
const path = require("path");
const fs = require("fs");
const FormData = require("form-data");
const axios = require('axios');


const app = express();
app.use(cors());
app.use(express.json());
const port = process.env.PORT || 3000;


app.post("/extract-audio", (req, res) => {
  const { url } = req.body;
  if (!url) return res.status(400).json({ error: "Twitch URL required" });

  const outputFile = `audio_${Date.now()}.mp3`;

  const args = [
    "-x",
    "--audio-format", "mp3",
    "--audio-quality", "7",   // Set quality to 8 for smaller file size with decent quality
    "--postprocessor-args", "-ac 1 -ar 8000 -b:a 32k",  // Force mono audio, reduce sample rate to 8kHz, and lower bitrate to 32k
    url,
    "-o",
    outputFile
  ];

  const ytdlp = spawn("yt-dlp", args);
  const ytdlpLogger = createLatestLogger("[yt-dlp]");
  ytdlp.stdout.on("data", ytdlpLogger.log);
  ytdlp.stderr.on("data", ytdlpLogger.log);
  ytdlp.on("close", (code) => {
    if (code !== 0) {
      return res.status(500).json({ error: "Audio extraction failed" });
    }



    const filePath = path.resolve(outputFile);
    res.download(filePath, () => {
      // fs.unlinkSync(filePath);
    });
  });
});
function createLatestLogger(prefix, intervalMs = 5000) {
  let latest = null;

  const interval = setInterval(() => {
    if (latest) {
      console.log(`${prefix} ${latest}`);
      latest = null;
    }
  }, intervalMs);

  return {
    log: (data) => {
      const lines = data.toString().split("\n").filter(Boolean);
      if (lines.length > 0) {
        latest = lines[lines.length - 1];
      }
    },
    stop: () => clearInterval(interval),
  };
}
// app.post("/extract-audio", async (req, res) => {
//   const { url } = req.body;
//   console.log(url)
//   if (!url) return res.status(400).json({ error: "Twitch URL required" });

//   const timestamp = Date.now();
//   const outputFile = `audio_${timestamp}.mp3`;

//   // Step 1: Download + compress
//   const ytdlpArgs = [
//     "-x",
//     "--audio-format", "mp3",
//     "--audio-quality", "7",
//     "--postprocessor-args", "-ac 1 -ar 16000 -b:a 64k",
//     url,
//     "-o", outputFile
//   ];

//   const ytdlp = spawn("yt-dlp", ytdlpArgs);
//   const ytdlpLogger = createBufferedLogger("[yt-dlp]");
//   ytdlp.stdout.on("data", ytdlpLogger.log);
//   ytdlp.stderr.on("data", ytdlpLogger.log);
//   ytdlp.on("close", async (code) => {
//     ytdlpLogger.stop();
//     if (code !== 0) return res.status(500).json({ error: "Audio extraction failed" });

//     // Step 2: Split into ~10 MB chunks
//     const segmentPattern = `audio_${timestamp}_%03d.mp3`;
//     const ffmpegArgs = [
//       "-i", outputFile,
//       "-f", "segment",
//       "-segment_time", "2000",
//       "-c", "copy",
//       segmentPattern
//     ];

//     const ffmpeg = spawn("ffmpeg", ffmpegArgs);
//     const ffmpegLogger = createBufferedLogger("[ffmpeg]");
//     ffmpeg.stdout.on("data", ffmpegLogger.log);
//     ffmpeg.stderr.on("data", ffmpegLogger.log);
//     ffmpeg.on("close", async (ffmpegCode) => {
//       ffmpegLogger.stop();
//       if (ffmpegCode !== 0) return res.status(500).json({ error: "Splitting failed" });

//       const files = fs.readdirSync(".").filter(f => f.startsWith(`audio_${timestamp}_`));

//       const form = new FormData();
//       files.forEach(file => {
//         form.append("files", fs.createReadStream(file), { filename: file, contentType: "audio/mpeg" });
//       });

//       res.setHeader("Content-Type", `multipart/form-data; boundary=${form.getBoundary()}`);
//       form.pipe(res);

//       // Cleanup after response finishes
//       res.on("finish", () => {
//         files.forEach(f => { try { fs.unlinkSync(f); } catch (_) { } });
//         try { fs.unlinkSync(outputFile); } catch (_) { }
//       });
//     });
//   });
// });


app.post("/process-video", (req, res) => {  
  const { url, ffmpegCommand } = req.body;

  if (!url) {
    return res.status(400).json({ error: "URL and ffmpegCommand required" });
  }
  const safeDelete = (file) => {
    try {
      if (file && fs.existsSync(file)) fs.unlinkSync(file);
    } catch (e) {
      console.error("Delete failed:", file, e.message);
    }
  };

  const inputFile = path.join(__dirname, `input_${Date.now()}.mp4`).replace(/\\/g, '/');

  const ytdlpArgs = [
    "-f", "480p/best",
    "--merge-output-format", "mp4",
    url, "-o", inputFile,
  ];

  const ytdlp = spawn("yt-dlp", ytdlpArgs, { stdio: ["ignore", "pipe", "pipe"] });
  const ytdlpLogger = createLatestLogger("[yt-dlp]");
  ytdlp.stdout.on("data", ytdlpLogger.log);
  ytdlp.stderr.on("data", ytdlpLogger.log);

  ytdlp.on("close", (code) => {
    ytdlpLogger.stop();

    if (code !== 0 || !fs.existsSync(inputFile)) {
      safeDelete(inputFile);
      return res.status(500).json({ error: "Download failed" });
    }

    const commands = ffmpegCommand[0].full_command;
    const uploadedUrls = [];
    let i = 0;

    let outputFile = null;

    const cleanupAll = () => {
      safeDelete(inputFile);
      safeDelete(outputFile);
    };

    const runNext = () => {
      if (i >= commands.length) {
        cleanupAll();
        return res.json({ results: uploadedUrls });
      }

      console.log(`Video number: ${i + 1} started`);

      outputFile = path.join(__dirname, `output_${Date.now()}_${i}.mp4`).replace(/\\/g, '/');

      let ffmpegArgs;
      try {
        const ffmpegCmd = commands[i]
          .trim()
          .replace(/^"|"$/g, '')
          .replace(/{inputFile}/g, inputFile)
          .replace(/{outputFile}/g, outputFile);

        const match = ffmpegCmd.match(/(?:[^\s"]+|"[^"]*")+/g);
        if (!match) throw new Error("Invalid ffmpeg command");

        ffmpegArgs = match
          .map(arg => arg.replace(/^\\?"|\\?"$/g, ''))
          .slice(1);
      } catch (err) {
        cleanupAll();
        return res.status(500).json({ error: err.message });
      }

      const ffmpegProcess = spawn("ffmpeg", ffmpegArgs, { stdio: ["ignore", "pipe", "pipe"] });
      const ffmpegLogger = createLatestLogger("[ffmpeg]");

      ffmpegProcess.stderr.on("data", (d) => {
        console.log(d.toString());
      });

      ffmpegProcess.stdout.on("data", (d) => {
        console.log(d.toString());
      });

      ffmpegProcess.on("close", (code) => {
        ffmpegLogger.stop();

        if (code !== 0) {
          cleanupAll();
          return res.status(500).json({ error: `FFmpeg failed with code ${code}` });
        }

        console.log(`Started Sending video: ${i + 1} Video to tmpfile`);

        let uploadJson;
        try {
          const result = execSync(
            `curl -s -X POST https://tmpfiles.org/api/v1/upload -F "file=@${outputFile}"`
          ).toString();

          uploadJson = JSON.parse(result);
        } catch (err) {
          cleanupAll();
          return res.status(500).json({ error: "Upload failed" });
        }

        uploadedUrls.push(uploadJson);

        console.log(`Completed Sending video: ${i + 1} Video to tmpfile`);
        console.log(`This is the ${i + 1} ${JSON.stringify(uploadJson)}`);

        safeDelete(outputFile);

        i++;
        runNext();
      });
    };

    runNext();
  });
});

app.get('/', (req, res) => {
  res.json({ message: 'Hello from server' })
})

app.listen(port, () => console.log(`Server running on port ${port}`));