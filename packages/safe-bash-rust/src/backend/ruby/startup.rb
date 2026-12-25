
module Kernel
  [:system, :spawn, :exec, :`].each do |name|
    define_method(name) { |*| raise NotImplementedError, "Safe Bash Ruby does not support subprocesses (#{name})" }
    module_function name
  end
end
class << Process
  [:spawn, :exec].each do |name|
    define_method(name) { |*| raise NotImplementedError, "Safe Bash Ruby does not support subprocesses (#{name})" }
  end
end
class << IO
  def popen(*)
    raise NotImplementedError, 'Safe Bash Ruby does not support subprocesses (popen)'
  end
end
# Ruby's Gem marker follows --disable-gems and RUBYOPT; the WASI build needs
# its on-disk RubyGems implementation loaded when that marker is present.
require '/usr/local/lib/safe_bash_threads.rb'
require 'rubygems' if defined?(Gem)
