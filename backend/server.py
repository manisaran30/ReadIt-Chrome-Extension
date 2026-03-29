import io
import wave

import numpy as np
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field

from kittentts import KittenTTS


MODEL_NAME = "KittenML/kitten-tts-nano-0.8"
DEFAULT_VOICE = "Bella"
DEFAULT_SPEED = 1.0
SAMPLE_RATE = 24000

app = FastAPI(title="ReadIt Kitten TTS")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

model = KittenTTS(MODEL_NAME)


class TTSRequest(BaseModel):
    text: str = Field(min_length=1, max_length=12000)
    voice: str = DEFAULT_VOICE
    speed: float = Field(default=DEFAULT_SPEED, ge=0.7, le=1.5)


def pcm16_wav_bytes(audio: np.ndarray) -> bytes:
    clipped = np.clip(audio, -1.0, 1.0)
    pcm16 = (clipped * 32767).astype(np.int16)

    with io.BytesIO() as buffer:
        with wave.open(buffer, "wb") as wav_file:
            wav_file.setnchannels(1)
            wav_file.setsampwidth(2)
            wav_file.setframerate(SAMPLE_RATE)
            wav_file.writeframes(pcm16.tobytes())

        return buffer.getvalue()


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok", "model": MODEL_NAME}


@app.get("/voices")
def voices() -> JSONResponse:
    return JSONResponse({"voices": list(model.available_voices)})


@app.post("/tts")
def tts(payload: TTSRequest) -> Response:
    text = payload.text.strip()

    if not text:
        raise HTTPException(status_code=400, detail="Text is required.")

    if payload.voice not in model.available_voices:
        raise HTTPException(status_code=400, detail="Unsupported voice.")

    audio = model.generate(text, voice=payload.voice, speed=payload.speed)
    wav_bytes = pcm16_wav_bytes(audio)
    return Response(content=wav_bytes, media_type="audio/wav")

if __name__ == "__main__":
    import uvicorn

    uvicorn.run("server:app", host="127.0.0.1", port=8005, reload=False)

