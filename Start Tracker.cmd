@echo off
rem Double-click to start the Overwatch match tracker (capture\Track-Match.ps1).
rem Works from anywhere: paths are relative to this file. A desktop shortcut to
rem it is made by capture\Make-Shortcut.ps1. Extra arguments are passed on,
rem e.g. "Start Tracker.cmd" -NoCatchUp
title Overwatch Match Tracker
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0capture\Track-Match.ps1" %*
rem Stopped from the tray menu (exit code 0): just close. Anything else: keep
rem the window open so the last messages can be read.
if errorlevel 1 (
  echo.
  echo The tracker has stopped. Press any key to close this window.
  pause >nul
)
