import { Composition } from "remotion";
import { FlagGraphVideo, totalFrames } from "./Video.jsx";

export const Root = () => (
  <Composition id="FlagGraph" component={FlagGraphVideo} durationInFrames={totalFrames()} fps={30} width={1920} height={1080} />
);
