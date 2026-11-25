@echo off
echo === Japanese Designer Fashion Tracker (Windows) ===

IF NOT EXIST "venv" (
    echo [1/3] Creating virtual environment...
    python -m venv venv
)

echo [2/3] Activating virtual environment...
call venv\Scripts\activate

echo [3/3] Installing dependencies...
pip install -r requirements.txt
playwright install chromium

IF NOT EXIST "data\tracker.db" (
    echo Seeding database...
    python bookmarks_parser.py
)

echo.
echo =========================================================
echo  Starting Local Web Dashboard on http://localhost:8080
echo =========================================================
python app.py
pause
