# `verkstedt/actions/create-github-app-token`

Generate a GitHub App token if `app-id` and `private-key` inputs are
both provided. Falls back to `github.token`.

Example usage:

```yaml
- name: GitHub App token
  id: app-token
  uses: verkstedt/actions/create-github-app-token@v1
  with:
    app-id: ${{ vars.GH_AUTH_APP_ID }}
    private-key: ${{ secrets.GH_AUTH_APP_SECRET }}

- name: Setup
  uses: verkstedt/actions/setup@v1
  with:
    token: ${{ steps.app-token.outputs.token }}
```

The generated token covers every repository of the `owner` that the app
is installed in, but by default it can only read their contents.

## Write access

If you need write access to repository contents or pull requests, ask for
it with `permission-*` inputs:

```yaml
- name: GitHub App token
  id: app-token
  uses: verkstedt/actions/create-github-app-token@v1
  with:
    app-id: ${{ vars.GH_AUTH_APP_ID }}
    private-key: ${{ secrets.GH_AUTH_APP_SECRET }}
    permission-contents: write
    permission-pull-requests: write

- name: Setup
  uses: verkstedt/actions/setup@v1
  with:
    token: ${{ steps.app-token.outputs.token }}
    # This will allow later steps to `git push`
    persist-credentials: true
```

These inputs don’t affect the `github.token` fallback. It only covers
the repository the workflow runs in, and what it can do depends on
`permissions` of the workflow job, which may include write access.

If you need any other permissions, use
[`actions/create-github-app-token`](https://github.com/actions/create-github-app-token)
directly.
