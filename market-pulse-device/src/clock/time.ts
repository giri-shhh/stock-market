export function handAngles(hour: number, minute: number, second: number, ms: number) {
  const seconds = second + ms / 1000;
  const minutes = minute + seconds / 60;
  const hours = hour % 12 + minutes / 60;
  return { hour: hours * 30, minute: minutes * 6, second: seconds * 6 };
}

export function createClockReader(timeZone: string, format: '12h' | '24h') {
  const formatter = new Intl.DateTimeFormat('en-IN', {
    timeZone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit',
    weekday: 'short', day: '2-digit', month: 'short', timeZoneName: 'short',
  });

  return (timestamp: number) => {
    const parts = Object.fromEntries(formatter.formatToParts(timestamp).map(p => [p.type, p.value]));
    const hour = Number(parts.hour);
    const minute = Number(parts.minute);
    const displayHour = format === '12h' ? hour % 12 || 12 : hour;
    return {
      hour, minute,
      time: String(displayHour).padStart(2, '0') + ':' + parts.minute,
      meridiem: format === '12h' ? (hour < 12 ? 'AM' : 'PM') : '',
      zone: timeZone === 'Asia/Kolkata' ? 'IST' : parts.timeZoneName,
      date: `${parts.weekday} ${parts.day} ${parts.month}`.toUpperCase(),
    };
  };
}
