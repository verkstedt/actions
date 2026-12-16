# `verkstedt/actions/check-licenses`

Checks licenses of npm dependencies with
[`@verkstedt/check-licenses`](https://www.npmjs.com/package/@verkstedt/check-licenses)
and notifies on Slack about violations on main and production branches
and version tags.

Already included in the [CI workflow](../README.md#ci). Use it directly
in projects that don’t use it. It needs the code checked out and
dependencies installed, e.g. with `verkstedt/actions/setup`.

Run it in a dedicated job: the “violations resolved” notification looks
at the result of the whole job in the previous run.

Example usage:

```yaml
check-licenses:
  name: 'Check licenses'
  runs-on: ubuntu-latest
  permissions:
    # Look up previous runs to notify when violations get resolved
    actions: read
    contents: read
  steps:
    - name: Setup
      uses: verkstedt/actions/setup@v1

    - name: Check licenses
      uses: verkstedt/actions/check-licenses@v1
      with:
        allow-licenses: |
          ${{ vars.LICENSE_CHECK_ALLOW_LICENSES_GLOBAL }}
          ${{ vars.LICENSE_CHECK_ALLOW_LICENSES }}
        allow-licenses-dev: |
          ${{ vars.LICENSE_CHECK_ALLOW_LICENSES_DEV_GLOBAL }}
          ${{ vars.LICENSE_CHECK_ALLOW_LICENSES_DEV }}
        exclude-packages: |
          ${{ vars.LICENSE_CHECK_EXCLUDE_PACKAGES_GLOBAL }}
          ${{ vars.LICENSE_CHECK_EXCLUDE_PACKAGES }}
        exclude-packages-dev: |
          ${{ vars.LICENSE_CHECK_EXCLUDE_PACKAGES_DEV_GLOBAL }}
          ${{ vars.LICENSE_CHECK_EXCLUDE_PACKAGES_DEV }}
        clarifications: ${{ vars.LICENSE_CHECK_CLARIFICATIONS }}
        slack-bot-token: ${{ secrets.SLACK_BOT_TOKEN }}
        slack-channel-id: ${{ vars.LICENSE_VIOLATIONS_SLACK_CHANNEL_ID }}
```

See [action.yaml](./action.yaml) for all inputs.
