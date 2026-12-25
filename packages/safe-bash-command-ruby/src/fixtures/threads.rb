Thread.new { puts 'done' }.join
main = Thread.current
shared = []
thread = Thread.new(shared, 42) do |values, value|
  raise 'main thread identity' unless Thread.main.equal?(main)
  values << value
  Thread.current
end
raise 'nonblocking join' unless thread.join(0).nil?
raise 'join identity' unless thread.join.equal?(thread)
raise 'return value' unless thread.value.equal?(thread)
raise 'shared state' unless shared == [42]
raise 'finished status' unless !thread.alive? && thread.status == false
raise 'main identity' unless Thread.current.equal?(main) && Thread.list == [main]

outer = Thread.new { Thread.new { 6 * 7 }.value }
raise 'nested join' unless outer.value == 42

ready = false
waiting = Thread.new { Thread.pass until ready; 'ready' }
raise 'timed join' unless waiting.join(0.001).nil?
Thread.new { ready = true }.join
raise 'resume after timeout' unless waiting.value == 'ready'

# Both the main script and a guest thread must let other computations progress.
ready = false
Thread.new { ready = true }
count = 0
count += 1 until ready
ready = false
reader = Thread.new { count += 1 until ready; :finished }
writer = Thread.new { ready = true }
raise 'compute scheduling' unless reader.value == :finished
writer.join

Thread.report_on_exception = false
failed = Thread.new { raise ArgumentError, 'thread failure' }
begin
  failed.join
  raise 'lost exception'
rescue ArgumentError => error
  raise 'changed exception' unless error.message == 'thread failure'
end
raise 'failed status' unless !failed.alive? && failed.status.nil?
Thread.new do
  begin
    Thread.current.join
    raise 'self join accepted'
  rescue ThreadError
  end
end.join

Thread.new do
  File.write('/thread-output', 'shared file')
  raise 'ambient files' if File.exist?('/etc/passwd')
  begin
    File.write('/usr/local/lib/safe_bash_threads.rb', 'changed')
    raise 'writable runtime'
  rescue Errno::EROFS
  end
  begin
    system('echo', 'unsafe')
    raise 'ambient subprocess'
  rescue NotImplementedError
  end
end.join
raise 'file state' unless File.read('/thread-output') == 'shared file'
puts 'threads ok'
