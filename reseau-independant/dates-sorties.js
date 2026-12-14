'use strict';

function formatEventText(text, eventDate) {
  if (!eventDate) return text;
  return text.replace(
    /^(Événement : [\s\S]{1,80}?\nDate : )(\d{4}-\d{2}-\d{2})(?=(?: à \d{2}:\d{2})?\n)/u,
    (match, prefix, value) => value === eventDate ? prefix + value.split('-').reverse().join('/') : match
  );
}
