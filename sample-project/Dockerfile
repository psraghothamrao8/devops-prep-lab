# 1. Start from a small official Python image (slim = fewer packages = fewer CVEs)
FROM python:3.11-slim

# 2. Do not write .pyc files; print logs straight away
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

# 3. Install dependencies first, so Docker can cache this layer
COPY app/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# 4. Copy the application code
COPY app/ ./app

# 5. Run as a non-root user (security best practice)
RUN useradd --uid 10001 appuser
USER 10001

EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
