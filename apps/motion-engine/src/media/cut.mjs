// FFmpeg normalizes to the container start. Keep that common clock when
// padding late audio or looking up the picture covering an in-between cut.
export function cutArgs(meta,clips,choice){
  const {audioStream,videoStream}=choice;
  const sound=audioStream!=='mute';
  const fps=clips[0].outputFps??30;
  const filters=[],inputs=[];
  for(const [i,c] of clips.entries()){
    const start=c.startMs/1000,end=c.endMs/1000,duration=end-start;
    filters.push(`[0:${videoStream}]trim=end=${end},setpts=PTS-${start}/TB,`+
      `fps=fps=${fps}:start_time=0:round=up,tpad=stop_mode=clone:stop_duration=1,trim=duration=${duration}[v${i}]`);
    if(sound){
      filters.push(`[0:${audioStream}]aresample=async=1:first_pts=0,apad,atrim=start=${start}:end=${end},asetpts=PTS-STARTPTS[a${i}]`);
    }
    inputs.push(`[v${i}]`+(sound?`[a${i}]`:''));
  }
  filters.push(inputs.join('')+`concat=n=${clips.length}:v=1:a=${+sound}[v]`+(sound?'[a]':''));
  return ['-i',meta.filePath,'-filter_complex',filters.join(';'),'-map','[v]',
    ...(sound?['-map','[a]','-c:a','aac']:[]),'-c:v','libx264','-pix_fmt','yuv420p','-r',String(fps)];
}
