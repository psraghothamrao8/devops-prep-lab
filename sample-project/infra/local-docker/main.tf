# Practise real Terraform with NO cloud account.
# This uses the Docker provider to "provision" the defect-api container on
# your own laptop. Same workflow as AKS: init -> plan -> apply -> destroy.
#
# Before running: build the image once from the sample-project folder:
#   docker build -t defect-api:1.0.0 .

terraform {
  required_providers {
    docker = {
      source  = "kreuzwerker/docker"
      version = "~> 3.0"
    }
  }
}

# Windows (Docker Desktop). On Mac or Linux use "unix:///var/run/docker.sock"
provider "docker" {
  host = "npipe:////.//pipe//docker_engine"
}

resource "docker_container" "defect_api" {
  name  = "defect-api-tf"
  image = "defect-api:1.0.0"

  ports {
    internal = 8000
    external = 8001
  }

  env = ["APP_VERSION=1.0.0"]
}

output "url" {
  value = "http://localhost:8001/health"
}
