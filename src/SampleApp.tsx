import React, { useEffect, useMemo, useState } from "react";
import { Box, Text, useApp, useInput, useStdout } from "ink";
import { axis, block, columnsPerYear, NAME_WIDTH, type Instrument, type InstrumentLine } from "./instrument.js";

const ACCENT = "#abc7ff";
const QUIET = "#9da2ab";
const HERE = "#33405a"; // the pointer's column
const DROUGHT = "#3f2d0c"; // a declared drought, from the rain down
const STEP_MS = 420;
const STORY_MS = 3400;
const OPENING_MS = 34;

interface LineProps {
  line: InstrumentLine;
  colour: string;
  at: number;
  shown: number;
  wide: number;
  drought: Set<number>;
  reading: boolean;
}

function Line({ line, colour, at, shown, wide, drought, reading }: LineProps) {
  const dry = line.layer === "place" || line.layer === "bank";
  return (
    <Text wrap="truncate">
      <Text color={QUIET}>{`  ${line.name}`.padEnd(NAME_WIDTH)}</Text>
      {line.steps.map((step, i) => (
        <Text key={i} color={i === at ? "#ffffff" : colour} backgroundColor={i === at ? HERE : dry && drought.has(i) && i < shown ? DROUGHT : undefined}>
          {block(i < shown ? step : null).repeat(wide)}
        </Text>
      ))}
      {reading ? <Text>{`  ${line.says[at]}`}</Text> : null}
    </Text>
  );
}

export default function SampleApp({ it, start }: { it: Instrument; start: number }) {
  const { exit } = useApp();
  const { stdout } = useStdout();
  const [width, setWidth] = useState(stdout?.columns ?? 80);
  const [at, setAt] = useState(start);
  const [playing, setPlaying] = useState(false);
  const [shown, setShown] = useState(0);
  const last = it.years.length - 1;
  const drought = useMemo(() => new Set(it.drought), [it]);
  const stops = useMemo(() => new Set(it.stories.map((story) => story.at)), [it]);

  useEffect(() => {
    const resized = () => setWidth(stdout?.columns ?? 80);
    stdout?.on("resize", resized);
    return () => { stdout?.off("resize", resized); };
  }, [stdout]);

  // The opening: the years draw once, left to right.
  useEffect(() => {
    if (shown > last) return;
    const timer = setTimeout(() => setShown(shown + 1), OPENING_MS);
    return () => clearTimeout(timer);
  }, [shown, last]);

  useEffect(() => {
    if (!playing) return;
    if (at === last) return setPlaying(false);
    const timer = setTimeout(() => setAt(at + 1), stops.has(at) ? STORY_MS : STEP_MS);
    return () => clearTimeout(timer);
  }, [playing, at, last, stops]);

  useInput((input, key) => {
    const go = (year: number) => { setPlaying(false); setAt(Math.min(last, Math.max(0, year))); };
    if (input === "q" || key.escape) exit();
    else if (key.leftArrow || input === "h") go(at - 1);
    else if (key.rightArrow || input === "l") go(at + 1);
    else if (input === " " || input === "p") {
      if (!playing && at === last) setAt(0);
      setPlaying(!playing);
    } else if (/^[1-9]$/.test(input) && it.stories[Number(input) - 1]) go(it.stories[Number(input) - 1]!.at);
  });

  const wide = columnsPerYear(it, width);
  const reading = width >= NAME_WIDTH + wide * it.years.length + 26;
  const [title, sentence] = it.says[at]!;
  return (
    <Box flexDirection="column" width={Math.min(width, 124)}>
      <Text wrap="truncate"><Text color={ACCENT} bold>◆ LIQUILENS</Text> · {it.title}</Text>
      <Text color={QUIET}>{it.about}</Text>
      <Box marginTop={1} flexDirection="column" minHeight={3}>
        <Text><Text color={ACCENT} bold>{it.years[at]}</Text>  <Text bold>{title}</Text></Text>
        <Text>{sentence}</Text>
      </Box>
      {it.layers.map((layer) => (
        <Box key={layer.id} flexDirection="column">
          <Text color={layer.colour} bold>{layer.name}</Text>
          {it.lines.filter((line) => line.layer === layer.id).map((line) => (
            <Line key={line.id} line={line} colour={layer.colour} at={at} shown={shown} wide={wide} drought={drought} reading={reading} />
          ))}
        </Box>
      ))}
      <Text color={QUIET}>{" ".repeat(NAME_WIDTH) + axis(it, wide)}</Text>
      <Box marginTop={1} flexDirection="column">
        {it.stories.map((story, n) => (
          <Text key={story.year} color={story.at === at ? "#ffffff" : QUIET} bold={story.at === at} wrap="truncate">{`${n + 1} ${story.year}  ${story.title}`}</Text>
        ))}
      </Box>
      <Box marginTop={1} flexDirection="column">
        <Text color={QUIET}>{it.limits}</Text>
        <Text color={QUIET}>{it.sources}</Text>
        <Text><Text color={ACCENT}>← →</Text> move · <Text color={ACCENT}>space</Text> {playing ? "stop" : "play"} · <Text color={ACCENT}>1 to {it.stories.length}</Text> stories · <Text color={ACCENT}>q</Text> quit</Text>
      </Box>
    </Box>
  );
}
