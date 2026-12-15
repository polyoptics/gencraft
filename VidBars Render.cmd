@echo off
title VidBars Render
set PATH=%PATH%;C:\Program Files\nodejs
cd /d "%~dp0vidbars"
echo Film look drawing and bakes run on their own, with or without VidBars open.
echo This picks up any job that was cut short and lists where each one is.
echo.
node electron\lookRenderStore.cjs resume
echo.
pause
