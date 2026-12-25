# Wetter

Wetter-App, die viele Quellen zu einer Wahrscheinlichkeit verrechnet. Reines HTML/JS, kein Schlüssel, kein Server: `index.html` öffnen.

- `daten.js` holt bis zu 16 Wettermodelle, 7 Ensembles, MET Norway, DWD MOSMIX, Messstationen (MeteoSchweiz, DWD) und Luftwerte.
- `engine.js` vergleicht die Modellvorhersagen der letzten 30 Tage mit den Messungen, korrigiert Fehler am Ort, gewichtet die Modelle und kalibriert die Regenwahrscheinlichkeit.
- `app.js`, `stil.css`: Oberfläche.

Tests: `node --test`

Open-Meteo ist gratis für nicht kommerzielle Nutzung, mit Tageslimit pro Internetanschluss.
