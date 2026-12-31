FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    DATA_DIR=/data \
    PORT=7860

WORKDIR /app

COPY server/requirements.txt /app/server/requirements.txt
RUN pip install --no-cache-dir -r /app/server/requirements.txt

COPY server /app/server

RUN mkdir -p /data/workspace /data/logs && chmod -R 777 /data

EXPOSE 7860

CMD ["uvicorn", "server.bridge_api:app", "--host", "0.0.0.0", "--port", "7860"]
