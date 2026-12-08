# DevOps Prep Lab

A hands-on DevOps interview prep site. You build one small service end to end in tools
that look and behave like the real ones, all simulated in the browser:
Git and Azure Repos, Docker, JFrog Artifactory, Terraform with Azure, AKS with Helm,
Azure DevOps pipelines, Jenkins, Prometheus and Grafana, incident response, security
and air-gapped delivery.

Live site: https://psraghothamrao8.github.io/devops-prep-lab/

## Pages

- `index.html`: start here, the 12 steps and a map of the job description
- `lab.html`: the guided lab (terminal and tool screens side by side)
- `projects.html`: the resume projects explained, with likely questions
- `interview.html`: about 140 questions with short answers, search and flashcards
- `real.html`: how to run the same project for real, for free, on a Windows laptop

## The sample project

`sample-project/` is a real FastAPI service with a Dockerfile, Helm chart, Terraform,
Azure DevOps YAML, a Jenkinsfile, RBAC and alert rules. The lab shows these same files.
After changing anything in it, run `node tools/embed-files.mjs` to refresh the copy the
lab uses (`assets/js/project-files.js`).

No build step. Open `index.html` through any static web server.
