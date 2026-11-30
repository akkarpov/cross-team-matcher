FROM python:3.11.11-slim-bookworm AS wheels
WORKDIR /build
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev && rm -rf /var/lib/apt/lists/*
COPY requirements.txt .
RUN pip wheel --no-cache-dir --wheel-dir=/wheels -r requirements.txt

FROM python:3.11.11-slim-bookworm AS runtime
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PYTHONUTF8=1
RUN apt-get update && apt-get install -y --no-install-recommends postgresql-client && rm -rf /var/lib/apt/lists/*
COPY requirements.txt .
RUN --mount=from=wheels,source=/wheels,target=/wheels pip install --no-index --find-links=/wheels -r requirements.txt
COPY app ./app
COPY sql ./sql
COPY replication ./replication
COPY scripts ./scripts

FROM runtime AS docs
COPY requirements-dev.txt .
RUN grep '^Sphinx==' requirements-dev.txt > /tmp/docs-requirements.txt && pip install --no-cache-dir -r /tmp/docs-requirements.txt
COPY docs ./docs
COPY labs/lab2/main.cpp ./labs/lab2/main.cpp
COPY report/favicon.svg ./report/favicon.svg
RUN python scripts/build_docs.py

FROM runtime AS integration
COPY requirements-dev.txt .
RUN grep -E '^(pytest|httpx)==' requirements-dev.txt > /tmp/test-requirements.txt && pip install --no-cache-dir -r /tmp/test-requirements.txt
COPY contracts ./contracts
COPY tests ./tests
COPY pyproject.toml .
ENV MATCHER_SQL_TESTS=1 MATCHER_HTTP_TESTS=1 MATCHER_STAND_TESTS=1
CMD ["python", "-m", "pytest", "-q", "-k", "not test_t11_ and not test_t12_ and not test_t14_ and not test_t15_"]

FROM runtime
COPY --from=docs /app/docs/_build/html ./docs/_build/html
CMD ["python", "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
