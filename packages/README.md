# Shared packages

Code that two or more experiments use. Each subfolder is an npm workspace
package (its own package.json, `"name": "@xr-lab/<pkg>"`); experiments depend on
it with `"@xr-lab/<pkg>": "*"`. Empty until the second experiment needs something
the first already has.
