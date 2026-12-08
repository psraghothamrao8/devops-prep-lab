"""A stand-in for the ML model.

In a real project this would load a trained model file (for example an ONNX
or pickle file baked into the image or mounted from a volume). Here it is a
few simple rules so the service runs anywhere without a GPU.
"""
import os


class DefectModel:
    def __init__(self):
        # MODEL_PATH tells the service where the model file lives.
        # The default keeps local runs working.
        self.model_path = os.getenv("MODEL_PATH", "/models/defect-v1.onnx")

    def predict(self, particle_count: int, scratch_length_um: float):
        if scratch_length_um > 50:
            return "scratch", 0.93
        if particle_count > 200:
            return "particle_cluster", 0.88
        if particle_count > 40:
            return "particle", 0.71
        return "none", 0.97
