FROM python:3.12-slim

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY web-server ./web-server
RUN mkdir -p web-server/database/files web-server/tempdata

ENV PORT=8080
EXPOSE 8080

CMD ["python", "-u", "web-server/app.py"]
