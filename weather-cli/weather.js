const city = process.argv.slice(2).join(' ');

if (!city) {
  console.error('Please provide a city name');
  process.exit(1);
}

async function getWeather(city) {
  const url = `https://wttr.in/${encodeURIComponent(city)}?format=j1`;

  const res = await fetch(url);

  if (!res.ok) {
    console.error('No weather available for this city');
    process.exit(1);
  }

  const data = await res.json();

  const area = data.nearest_area?.[0];
  const current = data.current_condition?.[0];

  if (!area || !current) {
    console.error('No weather available for this city');
    process.exit(1);
  }

  const cityName = area.areaName?.[0]?.value ?? city;
  const country = area.country?.[0]?.value ?? '';
  const tempC = current.temp_C;
  const tempF = current.temp_F;
  const humidity = current.humidity;
  const condition = current.weatherDesc?.[0]?.value ?? 'Unknown';
  const feelsLikeC = current.FeelsLikeC;
  const windKmph = current.windspeedKmph;

  console.log('');
  console.log(`  Location   : ${cityName}${country ? ', ' + country : ''}`);
  console.log(`  Condition  : ${condition}`);
  console.log(`  Temperature: ${tempC}°C / ${tempF}°F (feels like ${feelsLikeC}°C)`);
  console.log(`  Humidity   : ${humidity}%`);
  console.log(`  Wind       : ${windKmph} km/h`);
  console.log('');
}

getWeather(city).catch((err) => {
  console.error('No weather available for this city');
  process.exit(1);
});
