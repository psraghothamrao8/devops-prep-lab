from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


def test_health():
    assert client.get("/health").json() == {"status": "ok"}


def test_predict_scratch():
    body = {"wafer_id": "W-1042", "particle_count": 12, "scratch_length_um": 80}
    result = client.post("/predict", json=body).json()
    assert result["defect"] == "scratch"
