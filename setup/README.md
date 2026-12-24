# `verkstedt/actions/setup`

Unified setup for Node.js projects.

- Check out the code
- Set up Node.js from `.nvmrc`
- Install packages (`npm` or `yarn`)
- Cache `node_modules`

You should have one `initial-setup` job that only calls this action and
then each other job `needs` your `initial-setup` job, but _also_
includes a step that uses `verkstedt/acitons/setup`.

This way all of the subsequent jobs _should_ use the cache warmed up in
the `initial-setup` job, but in case cache is pruned they will not fail.

## Using git after the setup

The token used for the checkout is not kept in git configuration, so that
install scripts of dependencies can’t read it from there. If later steps
need to authenticate, e.g. to `git push`, or to `git fetch` in a private
repository, set `persist-credentials`:

```yaml
- name: Setup
  uses: verkstedt/actions/setup@v1
  with:
    persist-credentials: true
```

Give the token only the permissions these steps need.
