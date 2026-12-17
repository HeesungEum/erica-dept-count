@echo off
chcp 65001 >nul
REM 폴더를 이 파일 위로 끌어다 놓으면 폴더 안의 hwpx를 번호 순서대로 합칩니다.
if "%~1"=="" (
  echo 합칠 폴더를 이 파일 위로 끌어다 놓으세요.
  pause
  exit /b 1
)
where py >nul 2>nul && (set PY=py -3) || (set PY=python)
%PY% "%~dp0hwpx_merge.py" "%~1" -o "%~1\..\합본_%date:~0,4%%date:~5,2%%date:~8,2%.hwpx"
echo.
pause
