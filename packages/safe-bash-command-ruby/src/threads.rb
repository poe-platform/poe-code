# The WASI build has fibers but no OS threads. Keep computational threads in
# the same VM: closures, globals and files retain their normal object identity,
# and every instruction remains subject to the host's Wasm limits.
module SafeBashThreads
  @threads = []
  @current = nil
  @ticks = 0

  class << self
    attr_reader :current, :threads

    def start(args, block)
      raise ThreadError, 'must be called with a block' unless block
      thread = Task.new(args, block)
      @threads << thread
      @trace.enable unless @trace.enabled?
      thread
    end

    def step
      thread = @threads.shift
      return unless thread
      @current = thread
      begin
        thread.fiber.resume
      ensure
        @current = nil
        @threads << thread if thread.alive?
        @trace.disable if @threads.empty?
      end
      error = thread.error
      raise error if error && (error.is_a?(SystemExit) || thread.abort_on_exception)
    end

    def pass
      if @current
        Fiber.yield
      else
        step
      end
      nil
    end
  end

  class Task
    attr_reader :fiber, :error, :waiting
    attr_accessor :report_on_exception, :abort_on_exception, :name

    def initialize(args, block)
      @report_on_exception = Thread.report_on_exception
      @abort_on_exception = Thread.abort_on_exception
      @fiber = Fiber.new do
        begin
          @value = block.call(*args)
        rescue Exception => error
          @error = error
          warn error.full_message if @report_on_exception && !error.is_a?(SystemExit)
        end
      end
    end

    def join(timeout = nil)
      caller = SafeBashThreads.current
      target = self
      while target
        raise ThreadError, 'Target thread must not be current thread' if target.equal?(caller)
        target = target.waiting
      end
      deadline = Process.clock_gettime(Process::CLOCK_MONOTONIC) + timeout if timeout
      caller.instance_variable_set(:@waiting, self) if caller
      begin
        while alive?
          return nil if deadline && Process.clock_gettime(Process::CLOCK_MONOTONIC) >= deadline
          SafeBashThreads.pass
        end
        raise @error if @error
        self
      ensure
        caller.instance_variable_set(:@waiting, nil) if caller
      end
    end

    def value
      join
      @value
    end

    def alive?
      @fiber.alive?
    end

    def status
      alive? ? (@waiting ? 'sleep' : 'run') : (@error ? nil : false)
    end
  end

  # Ruby-level checkpoints schedule even a computation that never calls pass.
  # Do not interrupt scheduler bookkeeping or yield out of a caller's Fiber.
  root = Fiber.current
  @trace = TracePoint.new(:line, :b_call, :c_return) do |event|
    next if event.path == __FILE__
    @ticks += 1
    next unless @ticks >= 256
    @ticks = 0
    if @current
      Fiber.yield if Fiber.current.equal?(@current.fiber)
    elsif Fiber.current.equal?(root)
      TracePoint.allow_reentry { step }
    end
  end
end

class << Thread
  alias_method :wasi_current, :current

  def new(*args, &block)
    SafeBashThreads.start(args, block)
  end
  alias_method :start, :new
  alias_method :fork, :new

  def current
    SafeBashThreads.current || wasi_current
  end

  def list
    [main, SafeBashThreads.current, *SafeBashThreads.threads].compact
  end

  def pass
    SafeBashThreads.pass
  end
end
