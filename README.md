# verkstedt GitHub actions

- [projects using this](https://github.com/search?type=code&q=-repo:verkstedt/actions+path:.github/workflows/+uses:+verkstedt/actions)

<img alt="" src="./screenshots/run.png" />

## Technical design

Read [`DESIGN.md`](./DESIGN.md) for more information about goals of this
project and how things are organised and why.

## Quick start

1. Copy `workflow-templates/*.yaml` files from
   [verkstedt/.github][workflow-templates] (_not_ this repository) to
   `.github/workflows/` in your repository.
   - skip `chromatic`, if your project doesn’t use it
   - skip `jira`, if your project doesn’t use it

2. If your project doesn’t have `package.json` in the root, change
   `working-directory` from `.` in all of the files that define it.

   If you have multiple `package.json` files, create separate YAML files
   for each of them. Also change `name:` to be able to distinguish
   between them.

3. You might have these defined on the GitHub organisation level, but
   want to overwrite them with project–specific values:
   - `SLACK_CHANNEL_ID` var, if you have a project–specific channel
     - In Slack, open the channel.
     - Open the channel details (the channel name on the top of the screen)
     - The channel ID is at the bottom

   - `JIRA_STATUS_*` vars, if your project uses custom status names. You
     can also set var to empty string to disable that transition.

4. Create a test PR to check if workflows run as expected.

   Some of the checks are skipped for draft PRs, so make sure to
   publish.
   1. When workflows run, they will most probably fail, because some
      secrets and/or vars are missing, but error messages should guide
      you where to take them from.

   2. If “CI” workflow didn’t detect something you’d want it to run,
      customise it (see comments in the file).

   3. Set your `main` branch as protected and require passing the checks. 🔓

      Make all of the “CI / CI / (…)” checks that were not skipped in
      your test PR required. If you use Chromatic, you’ll also want to
      make “UI Tests” required.

## Workflows

### CI

Template:
<https://github.com/verkstedt/.github/tree/main/workflow-templates/ci.yaml>

First runs setup action to warm up the cache and then runs detected npm
scripts as paralel jobs:

- `lint:js`
- `lint:ts`
- `lint:css`
- `lint:missing-translations`
- `lint` (if no `lint:*` scripts present)
- `test:unit`
- `test` (if no `test:*` scripts present)
- `build`

Also includes:

- [check-licenses](./check-licenses/README.md) action
- [Security](#security) workflow

> [!TIP]
> If your repo has git submodules with private repos, you will need some [additional setup](#user-content-submodules).

- [🔍 Repositories using this template](https://github.com/search?q=-is:archived+path:.github/workflows/ci.yaml+"https://github.com/verkstedt/.github/blob/main/workflow-templates/ci.yaml"&type=code)
- [🔍 Repositories using this workflow](https://github.com/search?q=-is:archived+path:.github/workflows/+"verkstedt/actions/.github/workflows/ci.yaml"+NOT+"https://github.com/verkstedt/.github/blob/main/workflow-templates/ci.yaml"&type=code)

#### What’s the deal with `:` in script names?

In many projects you might end up having more than one linter or tester
to run (e.g. `eslint`+`stylelint` or `jest`+`playwright`). To keep
things handy in the command like, we aim to have `npm run lint` run all
of the linters, but in the CI we want to run them separately to be able
to see what’s failing more clearly.

What you’ll want to do is install `npm-run-all2` in your project and
have something like:

```json
"scripts": {
  "lint": "npm-run-all 'lint:*'",
  "lint:js": "eslint .",
  "lint:css": "stylelint '**/*.css'"
}
```

### Security

Meant for PRs. Already included in [CI](#ci).

- Scans infrastructure files (Terraform, Dockerfile, Kubernetes, …) and
  looks for committed secrets with [Checkov].
- Checks if the PR adds dependencies with known vulnerabilities with
  [dependency review][dependency-review] (only in public repositories or
  when GitHub Code Security is available).

See [security.yaml](./.github/workflows/security.yaml) for details.

- [🔍 Repositories using this workflow](https://github.com/search?q=-is:archived+path:.github/workflows/+%22verkstedt/actions/.github/workflows/security.yaml%22&type=code)

### Vulnerabilities

Meant to be run before publishing or deploying, and on a schedule.

Fails if the repository has open Dependabot alerts or if [Grype] finds
fixable vulnerabilities in the given Docker image.

See [vulnerabilities.yaml](./.github/workflows/vulnerabilities.yaml) for
setup and details.

- [🔍 Repositories using this workflow](https://github.com/search?q=-is:archived+path:.github/workflows/+%22verkstedt/actions/.github/workflows/vulnerabilities.yaml%22&type=code)

### Chromatic

Template:
<https://github.com/verkstedt/.github/tree/main/workflow-templates/chromatic.yaml>

Builds [StoryBook] and publishes to [Chromatic].

Runs on `main` branch, published PRs and can be triggered manually.

Requires some vars and/or secrets.
See [./.github/workflows/chromatic.yaml][workflow-chromatic] for details.

> [!TIP]
> If your repo has git submodules with private repos, you will need some [additional setup](#user-content-submodules).

- [🔍 Repositories using this template](https://github.com/search?q=-is:archived+path:.github/workflows/chromatic.yaml+"https://github.com/verkstedt/.github/blob/main/workflow-templates/chromatic.yaml"&type=code)
- [🔍 Repositories using this workflow](https://github.com/search?q=-is:archived+path:.github/workflows/+"verkstedt/actions/.github/workflows/chromatic.yaml"+NOT+"https://github.com/verkstedt/.github/blob/main/workflow-templates/chromatic.yaml"&type=code)

### Jira

Template:
<https://github.com/verkstedt/.github/tree/main/workflow-templates/jira.yaml>

Moves [Jira] issues when PRs are created, published or merged.

Requires some vars and/or secrets.
See [./.github/workflows/jira.yaml][workflow-jira] for details.

- [🔍 Repositories using this template](https://github.com/search?q=-is:archived+path:.github/workflows/jira.yaml+"https://github.com/verkstedt/.github/blob/main/workflow-templates/jira.yaml"&type=code)
- [🔍 Repositories using this workflow](https://github.com/search?q=-is:archived+path:.github/workflows/+"verkstedt/actions/.github/workflows/jira.yaml"+NOT+"https://github.com/verkstedt/.github/blob/main/workflow-templates/jira.yaml"&type=code)

### Ref Comment in Commit

Template:
<https://github.com/verkstedt/.github/tree/main/workflow-templates/ref-comment-in-commit.yaml>

When a GH commit URL is included in commit message, link the commit from said comment.

- [🔍 Repositories using this template](https://github.com/search?q=-is:archived+path:.github/workflows/ref-comment-in-commit.yaml+"https://github.com/verkstedt/.github/blob/main/workflow-templates/ref-comment-in-commit.yaml"&type=code)
- [🔍 Repositories using this workflow](https://github.com/search?q=-is:archived+path:.github/workflows/+"verkstedt/actions/.github/workflows/ref-comment-in-commit.yaml"+NOT+"https://github.com/verkstedt/.github/blob/main/workflow-templates/ref-comment-in-commit.yaml"&type=code)

### Create Release

Template:
<https://github.com/verkstedt/.github/tree/main/workflow-templates/create-release.yaml>

See [create-release.yaml](./.github/workflows/create-release.yaml) for details.

- [🔍 Repositories using this template](https://github.com/search?q=-is:archived+path:.github/workflows/create-release.yaml+"https://github.com/verkstedt/.github/blob/main/workflow-templates/create-release.yaml"&type=code)
- [🔍 Repositories using this workflow](https://github.com/search?q=-is:archived+path:.github/workflows/+"verkstedt/actions/.github/workflows/create-release.yaml"+NOT+"https://github.com/verkstedt/.github/blob/main/workflow-templates/create-release.yaml"&type=code)

### Docker Build and Push

Template:
<https://github.com/verkstedt/.github/tree/main/workflow-templates/docker-build-push.yaml>

Build Docker image and push it to the registries.

See [docker-build-push.yaml](./.github/workflows/docker-build-push.yaml) for details.

- [🔍 Repositories using this template](https://github.com/search?q=-is:archived+path:.github/workflows/docker-build-push.yaml+"https://github.com/verkstedt/.github/blob/main/workflow-templates/docker-build-push.yaml"&type=code)
- [🔍 Repositories using this workflow](https://github.com/search?q=-is:archived+path:.github/workflows/+"verkstedt/actions/.github/workflows/docker-build-push.yaml"+NOT+"https://github.com/verkstedt/.github/blob/main/workflow-templates/docker-build-push.yaml"&type=code)

### Cloud Run Deployment

Deploy images to Google Cloud Run services or jobs.

See [deploy-cloudrun.yaml](./.github/workflows/deploy-cloudrun.yaml) for details.

- [🔍 Repositories using this workflow](https://github.com/search?q=-is:archived+path:.github/workflows/+"verkstedt/actions/.github/workflows/deploy-cloudrun.yaml"+NOT+"https://github.com/verkstedt/.github/blob/main/workflow-templates/deploy-cloudrun.yaml"&type=code)

### Cloud Function Deployment

Deploy code to Google Cloud Function.

See [deploy-cloudfunction.yaml](./.github/workflows/deploy-cloudfunction.yaml) for details.

- [🔍 Repositories using this workflow](https://github.com/search?q=-is:archived+path:.github/workflows/+"verkstedt/actions/.github/workflows/deploy-cloudfunction.yaml"+NOT+"https://github.com/verkstedt/.github/blob/main/workflow-templates/deploy-cloudfunction.yaml"&type=code)

### Dependabot auto-merge

Enables GitHub auto-merge on Dependabot PRs with patch updates and
approves them, so they are merged once all required checks pass.

See [dependabot-auto-merge.yaml](./.github/workflows/dependabot-auto-merge.yaml)
for setup and details.

- [🔍 Repositories using this workflow](https://github.com/search?q=-is:archived+path:.github/workflows/+%22verkstedt/actions/.github/workflows/dependabot-auto-merge.yaml%22&type=code)

### Repo hygiene

Loop over repos in an org and check checking if they are set up
correctly. Open PRs fixing issues.

See [repo-hygiene.yaml](./.github/workflows/repo-hygiene.yaml) for details.

- [🔍 Repositories using this workflow](https://github.com/search?q=-is:archived+path:.github/workflows/+%22verkstedt/actions/.github/workflows/repo-hygiene.yaml%22&type=code)

## Deploying new versions of actions and workflows

You might have noticed that main branch in this repository is called
`v1` not `main`. This means that when something is merged, it will be
picked up by all projects using us `@v1`. We don’t create any release
git tags.

In case we’d have to introduce any breaking changes we will create a
`v2` branch (and set it as default), but we should try hard to avoid
that.

## FAQ

### How do I pass env vars to CI workflow?

If any of your npm scripts requires any env vars, set `env_vars` secret
in the repository. Make sure there’s `secrets: inherit` in your
`ci.yaml`.

<a id="user-content-submodules"></a>

### How to use repositories with private git submodules?

GitHub creates `github.token` that is used for checking out the code, but it has
access to only the repo it works on. If your repository has git submodules
pointing to private repositories, you will have to pass a token with access to
those repositories.

See [`create-github-app-token`](./create-github-app-token).

### How do I start something that’s required for running tests?

You have two options:

1. Modify your `npm test` script to do the setup for you.

   Example:

   Let’s assume that your `test` script runs `jest` and you need to run
   `npx mock-server` before.
   - Create separate script file, e.g. `./scripts/test.sh`:

     ```sh
     #!/bin/sh
     set -ue

     if [ -n "${CI-}" ]
     then
       npx mock-server &
       mock_server_pid=$!
       trap "kill \"$mock_server_pid\" 2>/dev/null" EXIT SIGINT SIGTERM SIGHUP
     fi

     jest "$@"
     ```

   - Update script in `package.json`: `"test": "./scripts/test.sh"`

2. Don’t use these workflows.

   See [Goals](./DESIGN.md#user-content-goals) for this project.

[storybook]: https://storybook.js.org/docs/get-started/install
[chromatic]: https://www.chromatic.com/start
[jira]: https://www.atlassian.com/software/jira
[checkov]: https://www.checkov.io/
[dependency-review]: https://github.com/actions/dependency-review-action
[grype]: https://github.com/anchore/grype
[workflow-chromatic]: ./.github/workflows/chromatic.yaml
[workflow-jira]: ./.github/workflows/jira.yaml
[workflow-templates]: https://github.com/verkstedt/.github/tree/main/workflow-templates

## License

[ISC](./LICENSE)
