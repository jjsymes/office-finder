.DEFAULT_GOAL := help

DIST       := dist
BUILD_DIR  := build
VERSION    := $(shell node -p "require('./manifest.json').version")
ZIP        := $(BUILD_DIR)/office-finder-v$(VERSION).zip
BIN        := node_modules/.bin

.PHONY: help install test test-watch test-suite coverage lint typecheck check verify verify-chrome build compile copy-static verify-dist dev icons clean-dist clean

help: ## Show this help
	@echo "office-finder - available targets:"
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) \
		| awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-15s\033[0m %s\n", $$1, $$2}'

install: ## Install dev dependencies (npm ci when a lockfile exists)
	@if [ -f package-lock.json ]; then npm ci; else npm install; fi

test: ## Run all unit tests
	@$(BIN)/jest

test-watch: ## Run Jest in watch mode
	@$(BIN)/jest --watch

test-suite: ## Run one test suite pattern and fail if 0 tests run (SUITE=<pattern>)
	@node scripts/run-test-suite.mjs "$(SUITE)"

coverage: ## Run tests with a coverage report in ./coverage
	@$(BIN)/jest --coverage

lint: ## Lint source and tests with ESLint (--max-warnings=0) and check invariants
	@$(BIN)/eslint . --max-warnings=0
	@./scripts/check-invariants.sh

typecheck: ## Type-check the extension and tests without emitting
	@$(BIN)/tsc -p tsconfig.json --noEmit
	@$(BIN)/tsc -p tsconfig.test.json --noEmit

check: ## Fast quiet inner loop: lint, invariants, typecheck, and silent Jest
	@./scripts/run-quiet.sh check "lint + invariants + typecheck + unit tests" \
		bash -euo pipefail -c '$(BIN)/eslint . --max-warnings=0 && ./scripts/check-invariants.sh && $(BIN)/tsc -p tsconfig.json --noEmit && $(BIN)/tsc -p tsconfig.test.json --noEmit && $(BIN)/jest --silent'

verify: ## Full pre-done gate: lint, invariants, typecheck, Jest, and dist build
	@./scripts/run-quiet.sh verify "lint + invariants + typecheck + full tests + build" \
		bash -euo pipefail -c '$(BIN)/eslint . --max-warnings=0 && ./scripts/check-invariants.sh && $(BIN)/tsc -p tsconfig.json --noEmit && $(BIN)/tsc -p tsconfig.test.json --noEmit && $(BIN)/jest && $(MAKE) --no-print-directory build'

verify-chrome: build ## Build dist/ and run the real-Chrome MV3 verification suite
	@node scripts/verify-chrome.mjs

build: clean-dist compile copy-static verify-dist ## Compile to dist/ and zip it into build/ for Chrome
	@mkdir -p $(BUILD_DIR)
	@cd $(DIST) && zip -qr -FS ../$(ZIP) .
	@echo "Built $(ZIP) - load $(DIST)/ unpacked, or upload the zip."

compile:
	@$(BIN)/tsc -p tsconfig.json

copy-static:
	@mkdir -p $(DIST)/options $(DIST)/popup
	@cp manifest.json $(DIST)/
	@cp -R icons $(DIST)/
	@cp src/options/options.html $(DIST)/options/
	@cp src/popup/popup.html src/popup/popup.css $(DIST)/popup/

verify-dist:
	@node scripts/verify-dist.mjs $(DIST)

dev: build ## Build once, then recompile on change (reload the extension in chrome://extensions)
	@echo "Watching for changes - Ctrl+C to stop."
	@$(BIN)/tsc -p tsconfig.json --watch --preserveWatchOutput

icons: ## Regenerate the extension PNG icons in icons/
	@node scripts/generate-icons.mjs

clean-dist:
	@rm -rf $(DIST)

clean: clean-dist ## Remove build artifacts, logs, coverage, and Jest cache
	@rm -rf $(BUILD_DIR) .build coverage
	@$(BIN)/jest --clearCache > /dev/null 2>&1 || true
