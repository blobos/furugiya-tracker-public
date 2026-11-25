#!/usr/bin/env bash
set -e

echo "=== Japanese Designer Fashion Tracker (Local venv) ==="

# Check Python
if ! command -v python3 &> /dev/null; then
    echo "[ERROR] python3 could not be found. Please install Python 3.10+."
    exit 1
fi

# 1. Create venv if not existing
if [ ! -d "venv" ]; then
    echo "[1/3] Creating virtual environment (venv)..."
    python3 -m venv venv
fi

# 2. Activate venv
echo "[2/3] Activating virtual environment..."
source venv/bin/activate

# 3. Install requirements
echo "[3/3] Checking dependencies..."
pip install -r requirements.txt
playwright install chromium

# 4. Ingest and seed DB if first run
if [ ! -f "data/tracker.db" ]; then
    echo "Initializing and seeding database from catalog & bookmarks..."
    python bookmarks_parser.py
fi

echo ""
echo "========================================================="
echo " Starting Local Web Dashboard on http://localhost:8080"
echo " (Press Ctrl+C to stop)"
echo "========================================================="
python app.py
